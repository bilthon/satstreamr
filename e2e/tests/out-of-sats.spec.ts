import { test, expect } from '../support/fixtures';
import { fundViewer, startStream, joinStream } from '../support/session';
import { payInvoice } from '../support/stack';
import { evidence } from '../support/evidence';

test('both roles pause on exhausted balance and recover after a Lightning top-up', async ({ tutor, viewer }) => {
  test.setTimeout(90_000);
  await fundViewer(viewer, 4);
  await joinStream(viewer, await startStream(tutor));
  await expect(viewer.locator('#out-of-sats-overlay')).toBeVisible({ timeout: 25_000 });
  await expect(tutor.locator('#out-of-sats-overlay')).toBeVisible();
  await expect(tutor.locator('#out-of-sats-overlay')).toContainText('Your viewer ran out of sats');
  expect(await tutor.locator('#local-video').evaluate((video: HTMLVideoElement) => {
    const stream = video.srcObject;
    return stream instanceof MediaStream && stream.getTracks().every(track => !track.enabled);
  })).toBe(true);
  const proof = evidence('out-of-sats');
  await proof.page(viewer, 'paused-viewer');
  await proof.page(tutor, 'paused-streamer');
  await viewer.locator('#out-of-sats-overlay').getByRole('button', { name: 'Top up', exact: true }).click();
  const panel = viewer.locator('#session-topup');
  await panel.getByRole('button', { name: 'Get invoice', exact: true }).click();
  await expect(panel.locator('code')).toHaveText(/^lnbcrt[0-9a-z]+$/);
  const invoice = (await panel.locator('code').innerText()).trim();
  const payment = await payInvoice(invoice);
  await expect(panel).toContainText('Received 120 S');
  await expect(viewer.locator('#out-of-sats-overlay')).toBeHidden();
  await expect(tutor.locator('#out-of-sats-overlay')).toBeHidden();
  expect(await tutor.locator('#local-video').evaluate((video: HTMLVideoElement) => {
    const stream = video.srcObject;
    return stream instanceof MediaStream && stream.getVideoTracks().every(track => track.enabled);
  })).toBe(true);
  const before = parseInt(await tutor.locator('#sats-received').innerText(), 10);
  await expect.poll(async () => parseInt(await tutor.locator('#sats-received').innerText(), 10), { timeout: 20_000 }).toBeGreaterThan(before);
  await proof.page(viewer, 'recovered');
  await proof.text('payment.txt', `bash infra/verify/pay-invoice.sh '${invoice}'\n${payment}\nBalance after recovery: ${await viewer.locator('#budget-display').innerText()}\n`);
  await viewer.getByRole('button', { name: 'Leave', exact: true }).click();
});

test('an unfunded session ends for both roles after the grace period', async ({ tutor, viewer }) => {
  test.setTimeout(100_000);
  await fundViewer(viewer, 4);
  await joinStream(viewer, await startStream(tutor));
  await expect(viewer.locator('#out-of-sats-overlay')).toBeVisible({ timeout: 25_000 });
  await expect(viewer.getByRole('dialog', { name: 'Session ended' })).toBeVisible({ timeout: 65_000 });
  await expect(tutor.getByRole('dialog', { name: 'Session ended' })).toBeVisible();
  await evidence('out-of-sats').page(viewer, 'expired');
});
