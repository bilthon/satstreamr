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
  await expect(viewer.locator('#payment-paused-banner')).toHaveClass(/visible/, { timeout: 20_000 });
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
  await expect(viewer.locator('#payment-paused-banner')).toHaveClass(/visible/, { timeout: 20_000 });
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
