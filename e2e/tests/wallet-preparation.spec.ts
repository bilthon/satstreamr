import type { Page } from '@playwright/test';
import { test, expect } from '../support/fixtures';
import { fundViewer, joinStream, startStream } from '../support/session';
import { evidence } from '../support/evidence';

test.use({ trace: 'off' });

// Sessions prepare about 30 minutes of payments. Exercise other budgets on its loaded wallet modules.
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

test('a session prepares half an hour of payments, then refills without interrupting them', async ({ viewer, tutor }) => {
  test.setTimeout(150_000);
  let swaps = 0;
  viewer.on('request', request => { if (request.method() === 'POST' && request.url().endsWith('/v1/swap')) swaps++; });
  await fundViewer(viewer, 20_000);
  await joinStream(viewer, await startStream(tutor));
  await expect(viewer.locator('#budget-display')).toHaveText('19999 S');
  const wallet = () => viewer.evaluate(() => {
    const { proofs } = JSON.parse(localStorage.getItem('satstreamr_wallet_proofs')!);
    const groups = JSON.parse(localStorage.getItem('satstreamr_wallet_chunks') ?? '{"groups":[]}').groups.length;
    return { proofs: proofs.length, groups, characters: Object.values({ ...localStorage }).join('').length };
  });
  const joined = await wallet();
  expect(joined.groups).toBeGreaterThan(170);
  expect(joined.groups).toBeLessThanOrEqual(180);
  expect(joined.proofs).toBeLessThan(200);
  // Discard ready payments except three, as if most of the half hour had passed.
  const left = await viewer.evaluate(async () => {
    const url = (part: string) => performance.getEntriesByType('resource').find(e => e.name.includes(part))!.name;
    const { getProofs, setProofs } = await import(url('/lib/wallet-store.ts'));
    let ready = 0;
    setProofs(getProofs().filter((p: { amount: number }) => p.amount !== 2 || ++ready <= 3));
    const seen: number[] = [];
    Object.assign(window, { seen });
    new MutationObserver(() => seen.push(Number(document.querySelector('#budget-display')!.textContent!.replace(/\D/g, ''))))
      .observe(document.querySelector('#budget-display')!, { childList: true, characterData: true, subtree: true });
    return getProofs().reduce((sum: number, p: { amount: number }) => sum + p.amount, 0);
  });
  await viewer.route('**/v1/swap', async route => { await new Promise(resolve => setTimeout(resolve, 6_000)); await route.continue(); });
  await expect.poll(async () => (await wallet()).groups, { timeout: 40_000 }).toBeGreaterThan(170);
  const before = Number(await tutor.locator('#sats-received').innerText());
  await expect.poll(async () => Number(await tutor.locator('#sats-received').innerText()), { timeout: 25_000 }).toBeGreaterThan(before + 1);
  const lowest = await viewer.evaluate(() => Math.min(...(window as unknown as { seen: number[] }).seen));
  expect(lowest).toBeGreaterThan(left - 20); // The balance never appears to drop while the mint splits it.
  expect(swaps).toBe(2);
  await evidence('wallet-preparation').text('refill.json', JSON.stringify({ joined, swaps, left, lowest, after: await wallet() }));
});
