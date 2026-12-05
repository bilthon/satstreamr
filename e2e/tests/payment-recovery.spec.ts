import { test, expect } from '../support/fixtures';
import { fundViewer, startStream, joinStream } from '../support/session';
import { evidence } from '../support/evidence';

declare global {
  interface Window { recoveryAckCount: number; }
}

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
