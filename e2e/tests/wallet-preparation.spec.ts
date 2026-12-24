import type { Page } from '@playwright/test';
import { test, expect } from '../support/fixtures';
import { fundViewer, joinStream, startStream } from '../support/session';
import { evidence } from '../support/evidence';

test.use({ trace: 'off' });

// The session UI uses the full balance. Exercise smaller budgets on its loaded wallet modules.
function prepare(viewer: Page, budget: number) {
  return viewer.evaluate(async budget => {
    const load = (name: string) => import(performance.getEntriesByType('resource')
      .find(entry => entry.name.includes(`/lib/${name}.ts`))!.name);
    const { preSplitProofs } = await load('cashu-wallet');
    const { getBalance, getChunkPlan } = await load('wallet-store');
    const payments = await preSplitProofs(2, budget);
    const groups: { amount: number }[][] = getChunkPlan().groups;
    const prepared = groups.flat().reduce((sum, p) => sum + p.amount, 0);
    return { budget, payments, groups: groups.length, prepared, balance: getBalance(), loose: getBalance() - prepared };
  }, budget);
}

function countSwaps(viewer: Page) {
  let swaps = 0;
  viewer.on('request', request => {
    if (request.method() === 'POST' && request.url().endsWith('/v1/swap')) swaps++;
  });
  return () => swaps;
}

test('preparation respects a partial budget including fees and cached groups after reload', async ({ viewer }) => {
  await fundViewer(viewer, 100);
  const swaps = countSwaps(viewer);
  const first = await prepare(viewer, 10);
  await viewer.reload();
  await expect(viewer.locator('#bar-balance')).toHaveText('99 S');
  const reduced = await prepare(viewer, 4);
  const reused = await prepare(viewer, 8);
  const report = { initialBalance: 100, rate: 2, swaps: swaps(), first, reduced, reused };
  await evidence('87-budget').text('regtest.json', JSON.stringify(report, null, 2));
  expect(first).toEqual({ budget: 10, payments: 4, groups: 4, prepared: 8, balance: 99, loose: 91 });
  expect(reduced).toEqual({ budget: 4, payments: 2, groups: 2, prepared: 4, balance: 99, loose: 95 });
  expect(reused).toEqual({ budget: 8, payments: 4, groups: 4, prepared: 8, balance: 99, loose: 91 });
  expect(swaps()).toBe(1);
});

test('preparation deducts fees from the remaining budget across swaps', async ({ viewer }) => {
  await fundViewer(viewer, 2048);
  const swaps = countSwaps(viewer);
  const result = await prepare(viewer, 1811);
  const report = { initialBalance: 2048, rate: 2, swaps: swaps(), ...result };
  await evidence('87-budget').text('regtest-batches.json', JSON.stringify(report, null, 2));
  expect(result).toEqual({ budget: 1811, payments: 904, groups: 904, prepared: 1808, balance: 2046, loose: 238 });
  expect(swaps()).toBe(2);
  await viewer.reload();
  await expect(viewer.locator('#bar-balance')).toHaveText('2,046 S');
});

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
