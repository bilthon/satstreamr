import { test, expect } from '../support/fixtures';
import { fundViewer, joinStream, startStream } from '../support/session';

test.use({ trace: 'off' });

for (const fault of ['before swap', 'after swap'] as const) {
  test(`Leave with an interrupted receipt ${fault}: reconcile from both wallets`, async ({ tutor, viewer }) => {
    test.setTimeout(85_000);
    await fundViewer(viewer, 1000);
    await joinStream(viewer, await startStream(tutor));
    let interrupted = true;
    let swaps = 0;
    await tutor.route('**/v1/swap', async route => {
      if (interrupted && fault === 'before swap') return route.abort('failed');
      const response = await route.fetch();
      expect(response.ok()).toBe(true);
      swaps++;
      if (interrupted) return route.abort('failed');
      await route.fulfill({ response });
    });
    await tutor.route('**/v1/restore', route => interrupted ? route.abort('failed') : route.continue());
    await expect(viewer.locator('#mint-grace-status')).toBeVisible({ timeout: 20_000 });
    await viewer.getByRole('button', { name: 'Leave', exact: true }).click();
    for (const page of [viewer, tutor]) {
      await page.locator('#summary-close-btn').click();
      await expect(page).toHaveURL(/\/app\/?$/);
      await page.reload();
      await expect(page.locator('#stream-payments')).toContainText('2 sats');
    }
    const incoming = tutor.locator('#stream-payments');
    const outgoing = viewer.locator('#stream-payments');
    await expect(incoming).toContainText('Incoming');
    await expect(outgoing).toContainText('Outgoing');
    await incoming.getByRole('button').click();
    await expect(incoming).toContainText('Not confirmed');
    await expect(tutor.locator('#bar-balance')).toHaveText('0 S');
    await outgoing.getByRole('button').click();
    await expect(outgoing).toContainText(fault === 'before swap' ? 'Still unspent' : 'Spent at the mint');
    await expect(viewer.locator('#bar-balance')).toHaveText('997 S');
    interrupted = false;
    await incoming.getByRole('button').click();
    await expect(incoming).toContainText('Credited after mint fees');
    await expect(tutor.locator('#bar-balance')).toHaveText('1 S');
    if (fault === 'before swap') await outgoing.getByRole('button').click();
    await expect(outgoing).toContainText('Spent at the mint');
    await tutor.reload();
    await viewer.reload();
    await expect(tutor.locator('#bar-balance')).toHaveText('1 S');
    await expect(incoming).toHaveCount(0);
    await expect(viewer.locator('#bar-balance')).toHaveText('997 S');
    await expect(outgoing).toContainText('Streamer confirmation missing');
    expect(swaps).toBe(1);
  });
}
