import { type Page } from '@playwright/test';
import { test, expect } from '../support/fixtures';
import { evidence } from '../support/evidence';
import { fundViewer, startStream, joinStream } from '../support/session';

async function received(tutor: Page) {
  // The receipt animation appends "+N S"; the leading number is the UI total.
  return parseInt(await tutor.locator('#sats-received').innerText(), 10);
}
async function budget(viewer: Page) {
  return parseInt(await viewer.locator('#budget-display').innerText(), 10);
}
async function liveVideo(page: Page) {
  for (const id of ['local-video', 'remote-video']) {
    await expect.poll(() => page.locator(`#${id}`).evaluate((node: HTMLVideoElement) => {
      const stream = node.srcObject;
      return stream instanceof MediaStream && stream.getVideoTracks().some(track => track.readyState === 'live')
        && node.readyState >= 2 && node.videoWidth > 0;
    }), { message: `${page.url()} ${id} receives live video` }).toBe(true);
  }
}

test('tutor invites a funded viewer, streams video, receives timed payments and ends cleanly', async ({ tutor, viewer }) => {
  const startProof = evidence('start-streaming');
  const joinProof = evidence('join-stream');
  await expect(tutor.locator('#bar-balance')).toHaveText('0 S');
  const { invoice, payment } = await fundViewer(viewer, 1000);
  await joinProof.text('pay-command.txt', `bash infra/verify/pay-invoice.sh '${invoice}'\n`);
  await joinProof.text('pay.txt', payment);
  const invite = await startStream(tutor);
  await expect(tutor.locator('aside #invite-section')).toBeVisible();
  await expect(tutor.locator('.stage #invite-section')).toHaveCount(0);
  await startProof.page(tutor, 'invite');
  await tutor.setViewportSize({ width: 390, height: 900 });
  await expect(tutor.locator('#copy-invite-btn')).toBeVisible();
  expect(await tutor.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await startProof.page(tutor, 'invite-mobile');
  await tutor.setViewportSize({ width: 1280, height: 720 });
  await startProof.text('actions.txt', `Click Start streaming; set 2 sats every 10 seconds on /app/live; click Start stream and get link.\nInvite: ${invite}\nSecond read: ${await tutor.locator('#invite-url').innerText()}\n`);
  // The chosen price survives the setup-to-session handoff and invite encoding.
  await joinStream(viewer, invite, async () => {
    await expect(viewer.locator('#cstep-confirm .kv')).toContainText('1,000 S');
    await expect(viewer.locator('.price-hero .big')).toHaveText('2 S every 10 s');
    await expect(tutor.locator('#sats-received')).toHaveText('0');
    await joinProof.page(viewer, 'confirm');
  });
  await expect(tutor.locator('#dc-status')).toHaveText('payment channel: open');
  await expect(tutor.locator('#tutor-stats + #invite-section')).toBeVisible();
  await expect(tutor.locator('#invite-url')).toHaveText(invite);
  await expect(tutor.getByText('Waiting for your viewer', { exact: true })).toHaveCount(0);
  await expect(viewer.locator('#invite-section')).toHaveCount(0);
  await tutor.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await tutor.getByRole('button', { name: 'Copy link', exact: true }).click();
  expect(await tutor.evaluate(() => navigator.clipboard.readText())).toBe(invite);
  // Mint pre-splitting temporarily removes the proofs; wait for its funded result.
  await expect(viewer.locator('#budget-display')).toHaveText('999 S');
  const preparedBudget = await budget(viewer);
  await expect(tutor.locator('#sats-received')).toHaveText('0');
  await liveVideo(tutor);
  await liveVideo(viewer);
  await joinProof.page(viewer, 'joined');
  await expect.poll(() => received(tutor), { timeout: 20_000 }).toBeGreaterThan(0);
  const firstReceived = await received(tutor);
  const firstBudget = await budget(viewer);
  expect(firstBudget).toBeLessThan(1000);
  await expect.poll(() => received(tutor), { timeout: 20_000 }).toBeGreaterThan(firstReceived);
  const nextReceived = await received(tutor);
  const nextBudget = await budget(viewer);
  expect(firstBudget - nextBudget).toBe(2);
  expect(nextReceived - firstReceived).toBeGreaterThan(0);
  // Receipts are net of mint swap fees, never more than the nominal viewer debit.
  expect(nextReceived - firstReceived).toBeLessThanOrEqual(firstBudget - nextBudget);
  await joinProof.text('payments.txt', `Tutor URL: ${tutor.url()}\nViewer URL: ${viewer.url()}\nPrepared budget (after mint splitting fees): ${preparedBudget}\nFirst receipt: ${firstReceived}; budget: ${firstBudget}\nNext receipt: ${nextReceived}; budget: ${nextBudget}\nBoth local and remote videos have live video tracks, decoded frames and nonzero width.\n`);
  await startProof.page(tutor, 'paid');
  await joinProof.page(viewer, 'paid');
  await viewer.getByRole('button', { name: 'Leave', exact: true }).click();
  for (const page of [viewer, tutor]) {
    await expect(page.getByRole('dialog', { name: 'Session ended' })).toBeVisible();
    await expect.poll(() => page.locator('#local-video').evaluate((node: HTMLVideoElement) => {
      const stream = node.srcObject;
      return !(stream instanceof MediaStream) || stream.getTracks().every(track => track.readyState === 'ended');
    })).toBe(true);
  }
  const paid = Number(await viewer.locator('#summary-sats').innerText());
  expect(paid).toBe(4);
  expect(paid).toBe(preparedBudget - nextBudget);
  await expect(tutor.locator('#summary-sats')).toHaveText(String(nextReceived));
  await joinProof.page(viewer, 'ended');
  await startProof.page(tutor, 'ended');
  await viewer.getByRole('dialog', { name: 'Session ended' }).getByRole('button', { name: 'Back to app', exact: true }).click();
  await expect(viewer).toHaveURL('https://consumer.localhost:5174/app');
  await expect(viewer.locator('#bar-balance')).toHaveText(`${nextBudget} S`);
  await joinProof.text('actions.txt', `Open ${invite} on viewer origin; inspect terms and unchanged 1,000 S balance; click Join stream; observe two timed receipts; click Leave; return to app.\nSecond read at ${viewer.url()}: ${await viewer.locator('#bar-balance').innerText()}\nCancel case not exercised in this acceptance journey.\n`);
});
