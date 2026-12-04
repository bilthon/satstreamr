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
  await expect(tutor.locator('#balance-display')).toHaveText('0 S');
  const { invoice, payment } = await fundViewer(viewer, 1000);
  await joinProof.text('pay-command.txt', `bash infra/verify/pay-invoice.sh '${invoice}'\n`);
  await joinProof.text('pay.txt', payment);
  const invite = await startStream(tutor);
  await startProof.page(tutor, 'invite');
  await startProof.text('actions.txt', `Click Start Streaming; verify room.html without session; click Start Session.\nInvite: ${invite}\nSecond read: ${await tutor.locator('#invite-url').innerText()}\n`);
  // Default rate is preserved: two sats every ten seconds, no free preview.
  await joinStream(viewer, invite, async () => {
    await expect(viewer.locator('#join-confirm-balance')).toHaveText('1,000 S');
    await expect(viewer.locator('#join-confirm-rate')).toHaveText('2 S every 10s');
    await expect(tutor.locator('#sats-received')).toHaveText('0');
    await joinProof.page(viewer, 'confirm');
  });
  await expect(tutor.locator('#dc-status')).toHaveText('payment channel: open');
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
  await viewer.getByRole('button', { name: 'Leave Session', exact: true }).click();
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
  await viewer.getByRole('dialog', { name: 'Session ended' }).getByRole('button', { name: 'Close', exact: true }).click();
  await expect(viewer).toHaveURL('https://consumer.localhost:5174/');
  await expect(viewer.locator('#balance-display')).toHaveText(`${nextBudget} S`);
  await joinProof.text('actions.txt', `Enter session from ${invite}; click Join; inspect idle channel and unchanged 1,000 S balance; click Accept & Join; observe two timed receipts; click Leave Session; close summary.\nSecond read at ${viewer.url()}: ${await viewer.locator('#balance-display').innerText()}\nCancel case not exercised in this acceptance journey.\n`);
});
