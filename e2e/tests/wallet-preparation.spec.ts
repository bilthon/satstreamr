import { test, expect } from '../support/fixtures';
import { fundViewer, joinStream, startStream } from '../support/session';
import { evidence } from '../support/evidence';

test.use({ trace: 'off' });

for (const failure of ['before submission', 'lost response', 'local write'] as const) {
  test(`wallet preparation survives reload: ${failure}`, async ({ viewer, tutor }) => {
    test.setTimeout(90_000);
    await fundViewer(viewer, 100);
    let requests = 0;
    let committed = 0;
    let restores = 0;
    viewer.on('request', request => {
      if (request.method() === 'POST' && request.url().endsWith('/v1/restore')) restores++;
    });
    if (failure === 'local write') await viewer.addInitScript(() => {
      if (location.pathname !== '/app/session') return;
      const write = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key === 'satstreamr_wallet_proofs' && this.getItem(key)?.includes('"preparation":') && !value.includes('"preparation":')) {
          Storage.prototype.setItem = write;
          throw new DOMException('Storage full', 'QuotaExceededError');
        }
        write.call(this, key, value);
      };
    });
    await viewer.route('**/v1/swap', async route => {
      if (route.request().method() !== 'POST') return route.continue();
      requests++;
      if (failure === 'before submission' && requests === 1) return route.abort('failed');
      const response = await route.fetch();
      expect(response.ok()).toBe(true);
      committed++;
      if (failure === 'lost response' && requests === 1) return route.abort('failed');
      await route.fulfill({ response });
    });
    await joinStream(viewer, await startStream(tutor));
    await expect(viewer.locator('#error')).toContainText('Wallet preparation pending');
    await expect(viewer.locator('#out-of-sats-overlay')).toHaveCount(0);
    await viewer.getByRole('button', { name: 'Leave', exact: true }).click();
    await viewer.locator('#summary-close-btn').click();
    await expect(viewer.locator('#pending-preparation')).toBeVisible();
    await viewer.reload();
    await expect(viewer.locator('#pending-preparation')).toBeVisible();
    await expect(viewer.locator('#bar-balance')).toHaveText('0 S');
    if (failure === 'lost response') {
      await viewer.route('**/v1/restore', route => route.abort('failed'));
      await viewer.getByRole('button', { name: 'Recover preparation' }).click();
      await expect(viewer.locator('#pending-preparation')).toContainText('Still waiting');
      await expect(viewer.locator('#bar-balance')).toHaveText('0 S');
      await viewer.unroute('**/v1/restore');
    }
    await viewer.getByRole('button', { name: 'Recover preparation' }).click();
    await expect(viewer.locator('#pending-preparation')).toHaveCount(0);
    await expect(viewer.locator('#bar-balance')).toHaveText('99 S');
    await viewer.reload();
    await expect(viewer.locator('#bar-balance')).toHaveText('99 S');
    expect(committed).toBe(1);
    expect(restores).toBe(failure === 'lost response' ? 2 : 1);
    expect(requests).toBe(failure === 'before submission' ? 2 : 1);
    await evidence('wallet-preparation').page(viewer, failure.replaceAll(' ', '-'));
  });
}
