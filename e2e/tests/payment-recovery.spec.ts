import { test, expect } from '../support/fixtures';
import { fundViewer, startStream, joinStream } from '../support/session';
import { evidence } from '../support/evidence';

declare global {
  interface Window { recoveryAckCount: number; }
}

test('mint outage pauses spending and resumes the same payment when the mint returns', async ({ tutor, viewer }) => {
  test.setTimeout(90_000);
  await fundViewer(viewer, 1000);
  await joinStream(viewer, await startStream(tutor));
  await expect(viewer.locator('#budget-display')).toHaveText('999 S');
  await tutor.route('**/v1/**', route => route.abort('failed'));
  await expect(viewer.locator('#mint-grace-status')).toBeVisible({ timeout: 20_000 });
  await expect(viewer.locator('#budget-display')).toHaveText('997 S');
  await viewer.waitForTimeout(12_000);
  await expect(viewer.locator('#budget-display')).toHaveText('997 S');
  await expect(tutor.locator('#sats-received')).toHaveText('0');
  await tutor.unroute('**/v1/**');
  await expect.poll(async () => parseInt(await tutor.locator('#sats-received').innerText(), 10), { timeout: 15_000 }).toBe(1);
  await expect(viewer.locator('#payment-paused-banner')).not.toHaveClass(/visible/);
  await expect(viewer.locator('#budget-display')).toHaveText('997 S');
  const proof = evidence('payment-recovery');
  await proof.page(viewer, 'mint-returned');
  await proof.text('mint-outage.txt', 'Blocked tutor mint requests for more than one billing interval. Viewer remained at 997 sats, tutor at zero. Unblocked mint; same payment settled, viewer remained at 997 sats, tutor received 1 sat net.\n');
  await viewer.getByRole('button', { name: 'Leave', exact: true }).click();
  await expect(viewer.locator('#summary-sats')).toHaveText('2');
});

test('mint grace survives reload, pauses media after 30 seconds, and recovers without catch-up charges', async ({ tutor, viewer }) => {
  test.setTimeout(120_000);
  const tracksEnabled = () => tutor.locator('#local-video').evaluate((node: HTMLVideoElement) => {
    const stream = node.srcObject;
    return stream instanceof MediaStream && stream.getTracks().length > 0 && stream.getTracks().every(track => track.enabled && track.readyState === 'live');
  });
  await fundViewer(viewer, 1000);
  await joinStream(viewer, await startStream(tutor));
  await expect(viewer.locator('#budget-display')).toHaveText('999 S');
  await tutor.route('**/v1/**', route => route.abort('failed'));
  for (const page of [tutor, viewer]) await expect(page.locator('#mint-grace-status')).toBeVisible({ timeout: 20_000 });
  expect(await tracksEnabled()).toBe(true);
  await expect(viewer.locator('#budget-display')).toHaveText('997 S');
  const proof = evidence('payment-recovery');
  await proof.page(viewer, 'mint-grace');
  await tutor.waitForTimeout(10_000);
  expect(await tracksEnabled()).toBe(true);
  await tutor.reload();
  await expect(tutor.locator('#dc-status')).toHaveText('payment channel: open', { timeout: 20_000 });
  await expect.poll(tracksEnabled, { timeout: 25_000 }).toBe(false);
  for (const page of [tutor, viewer]) {
    await expect(page.locator('#payment-paused-banner')).toHaveClass(/visible/);
    await expect(page.locator('#payment-paused-banner')).toContainText('Video paused');
    await expect(page.locator('#dc-status')).toHaveText('payment channel: open');
  }
  await viewer.waitForTimeout(5_000);
  await expect(viewer.locator('#budget-display')).toHaveText('997 S');
  await expect(tutor.locator('#sats-received')).toHaveText('0');
  await proof.page(viewer, 'mint-video-paused');
  await tutor.unroute('**/v1/**');
  await expect.poll(tracksEnabled, { timeout: 15_000 }).toBe(true);
  for (const page of [tutor, viewer]) await expect(page.locator('#payment-paused-banner')).not.toHaveClass(/visible/);
  await expect(viewer.locator('#budget-display')).toHaveText('997 S');
  await viewer.waitForTimeout(5_000);
  await expect(viewer.locator('#budget-display')).toHaveText('997 S');
  await expect(viewer.locator('#budget-display')).toHaveText('995 S', { timeout: 15_000 });
  await proof.page(viewer, 'mint-video-resumed');
  await proof.text('mint-grace.txt', 'Blocked the tutor mint after wallet preparation. Tracks stayed enabled during grace. Reloaded the tutor after ten seconds; the original deadline still disabled all tracks. The payment channel remained open and the viewer balance stayed at 997 sats. Unblocked the mint: the same payment settled, media resumed, and the next regular payment reduced the balance to 995 sats. No catch-up charges.\n');
  await viewer.getByRole('button', { name: 'Leave', exact: true }).click();
  await expect(viewer.locator('#summary-sats')).toHaveText('4');
});

test('a committed swap with a lost response recovers after both pages reload', async ({ tutor, viewer }) => {
  test.setTimeout(90_000);
  let swaps = 0;
  let allowRestore = false;
  await fundViewer(viewer, 1000);
  await joinStream(viewer, await startStream(tutor));
  await tutor.route('**/v1/swap', async route => {
    if (route.request().method() !== 'POST') { await route.continue(); return; }
    swaps++;
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    await route.abort('failed');
  });
  await tutor.route('**/v1/restore', route => allowRestore ? route.continue() : route.abort('failed'));
  await expect(viewer.locator('#mint-grace-status')).toBeVisible({ timeout: 20_000 });
  await expect(viewer.locator('#budget-display')).toHaveText('997 S');
  await tutor.reload();
  await expect(tutor.locator('#dc-status')).toHaveText('payment channel: open', { timeout: 20_000 });
  await viewer.reload();
  await expect(viewer.locator('#dc-status')).toHaveText('payment channel: open', { timeout: 20_000 });
  allowRestore = true;
  await expect.poll(async () => parseInt(await tutor.locator('#sats-received').innerText(), 10), { timeout: 20_000 }).toBe(1);
  await expect(viewer.locator('#payment-paused-banner')).not.toHaveClass(/visible/);
  await expect(viewer.locator('#budget-display')).toHaveText('997 S');
  expect(swaps).toBe(1);
  const proof = evidence('payment-recovery');
  await proof.page(viewer, 'mint-response-restored');
  await proof.text('mint-response-restored.txt', 'Mint completed /v1/swap, then its response was discarded. Both pages reloaded. /v1/restore recovered the persisted outputs. One swap, one 2-sat viewer debit, one 1-sat net receipt.\n');
  await viewer.getByRole('button', { name: 'Leave', exact: true }).click();
  await expect(viewer.locator('#summary-sats')).toHaveText('2');
});

test('a lost confirmation is repeated without a second mint claim or viewer debit', async ({ tutor, viewer }) => {
  await tutor.addInitScript(() => {
    window.recoveryAckCount = 0;
    const send = RTCDataChannel.prototype.send;
    RTCDataChannel.prototype.send = function (data: unknown) {
      if (typeof data === 'string') {
        const message: unknown = JSON.parse(data);
        if (message && typeof message === 'object' && 'type' in message && message.type === 'payment_ack') {
          window.recoveryAckCount++;
          if (window.recoveryAckCount === 1) return;
        }
      }
      Reflect.apply(send, this, [data]);
    };
  });
  let swaps = 0;
  tutor.on('request', request => { if (request.url().endsWith('/v1/swap') && request.method() === 'POST') swaps++; });
  await fundViewer(viewer, 1000);
  await joinStream(viewer, await startStream(tutor));
  await expect(viewer.locator('#budget-display')).toHaveText('999 S');
  await expect.poll(() => tutor.evaluate(() => window.recoveryAckCount), { timeout: 20_000 }).toBe(1);
  await expect(viewer.locator('#budget-display')).toHaveText('997 S');
  const received = parseInt(await tutor.locator('#sats-received').innerText(), 10);
  await expect.poll(() => tutor.evaluate(() => window.recoveryAckCount), { timeout: 10_000 }).toBe(2);
  expect(swaps).toBe(1);
  expect(parseInt(await tutor.locator('#sats-received').innerText(), 10)).toBe(received);
  await expect(viewer.locator('#budget-display')).toHaveText('997 S');
  const proof = evidence('payment-recovery');
  await proof.page(viewer, 'lost-ack-recovered');
  await proof.text('lost-ack.txt', 'Dropped the first payment_ack on the real data channel. Two ACK attempts, one mint swap, one 2-sat viewer debit.\n');
  await viewer.getByRole('button', { name: 'Leave', exact: true }).click();
  await expect(viewer.locator('#summary-sats')).toHaveText('2');
});
