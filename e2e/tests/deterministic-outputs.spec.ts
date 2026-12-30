import type { Page } from '@playwright/test';
import { test, expect } from '../support/fixtures';
import { fundViewer, joinStream, startStream } from '../support/session';
import { run } from '../support/stack';
import { evidence } from '../support/evidence';

test.use({ trace: 'off', screenshot: 'off', video: 'off' });

// Disposable regtest wallets only. Words move between test profiles in memory.
async function recoveryWords(page: Page): Promise<string> {
  await page.getByRole('button', { name: 'Show recovery phrase' }).click();
  const words = await page.locator('#recovery-words li').allTextContents();
  expect(words.length === 12).toBe(true);
  await page.locator('#recovery').getByRole('button', { name: 'Close', exact: true }).click();
  return words.join(' ');
}

test('clean discovery finds a paid deposit across the old 1200-counter boundary', async ({ viewer, page }) => {
  test.setTimeout(120_000);
  await viewer.locator('#wallet-btn').waitFor();
  // Simulate an unused reservation range before the first successful issuance.
  await viewer.evaluate(async () => {
    const { buildWallet } = await import('/src/lib/cashu-wallet.ts');
    const { updateWallet } = await import('/src/lib/wallet-store.ts');
    const { mintKeys } = await buildWallet();
    updateWallet((journal: { derivation: { next: Record<string, number> } }) => {
      journal.derivation.next[mintKeys.id] = 1199;
    });
  });
  await fundViewer(viewer, 100);
  const words = await recoveryWords(viewer);
  await viewer.context().close();
  await page.goto('https://consumer.localhost:5174/app');
  const coverage = await page.evaluate(async phrase => {
    const { discoverProofs } = await import('/src/lib/proof-discovery.ts');
    const before = localStorage.getItem('satstreamr_wallet_proofs');
    const narrow = await discoverProofs(phrase, { gapLimit: 1199 });
    const { findings, endExclusive } = await discoverProofs(phrase);
    let unspent = 0;
    for (const { proof, state } of findings) if (state === 'UNSPENT') unspent += proof.amount;
    return { narrow: narrow.findings.length, signed: findings.length, unspent, ends: Object.values(endExclusive),
      clean: localStorage.getItem('satstreamr_wallet_proofs') === before };
  }, words);
  expect(coverage).toMatchObject({ narrow: 0, signed: 3, unspent: 100, clean: true });
  expect(coverage.ends).toContain(3202);
  await evidence('nut13').text('gap-limit.json', JSON.stringify(coverage));
});

async function restored(page: Page) {
  return page.evaluate(async () => {
    const { getMintUrl } = await import('/src/lib/config.ts');
    const { readWalletJournal } = await import('/src/lib/payment-journal.ts');
    const sdk = performance.getEntriesByType('resource').find(e => e.name.includes('/deps/@cashu_cashu-ts.js'))!.name;
    const { CashuMint, CashuWallet } = await import(sdk);
    const { mnemonicToSeedSync } = await import(performance.getEntriesByType('resource').find(e => /deps\/@scure_bip39\.js/.test(e.name))!.name);
    const seed = mnemonicToSeedSync(readWalletJournal().derivation.words);
    const wallet = new CashuWallet(new CashuMint(getMintUrl()), { unit: 'sat', bip39seed: seed });
    await wallet.loadMint();
    const { derivation, proofs: local } = readWalletJournal();
    const [id, next] = Object.entries<number>(derivation.next)[0]!;
    const { proofs } = await wallet.restore(0, next, { keysetId: id });
    const states = await wallet.checkProofsStates(proofs);
    type Proof = { secret: string; C: string; amount: number };
    const unspent: Proof[] = proofs.filter((_: Proof, i: number) => states[i].state === 'UNSPENT');
    const exact = unspent.length === local.length && unspent.every(p => local.some((q: Proof) =>
      p.secret === q.secret && p.C === q.C && p.amount === q.amount));
    return { next, exact, signed: proofs.length, balance: unspent.reduce((sum, p) => sum + p.amount, 0) };
  });
}

test('deterministic issuance, interrupted preparation and Lightning change share a durable counter', async ({ viewer }) => {
  await viewer.locator('#wallet-btn').waitFor();
  await fundViewer(viewer, 1000);
  const issued = await restored(viewer);
  expect(issued).toMatchObject({ exact: true, balance: 1000 });
  expect(issued.next).toBe(issued.signed);
  await viewer.route('**/v1/swap', async route => {
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    await route.abort('failed');
  });
  const reserved = await viewer.evaluate(async () => {
    const url = performance.getEntriesByType('resource').find(e => e.name.includes('/lib/cashu-wallet.ts'))!.name;
    const { preSplitProofs } = await import(url);
    const { readWalletJournal } = await import('/src/lib/payment-journal.ts');
    try { await preSplitProofs(2, 10); } catch { /* discarded response */ }
    const journal = readWalletJournal();
    return { next: Object.values<number>(journal.derivation.next)[0], count: journal.preparation.plan.outputs.length };
  });
  expect(reserved.next).toBe(issued.next + reserved.count);
  await viewer.reload();
  await viewer.getByRole('button', { name: 'Recover preparation' }).click();
  await expect(viewer.locator('#bar-balance')).toHaveText('999 S');
  expect(await restored(viewer)).toMatchObject({ next: reserved.next, exact: true, balance: 999 });
  const node = ['exec', 'satstreamr-verify-lnd-customer', 'lncli', '--network=regtest'];
  const invoice = JSON.parse(await run('docker', [...node, 'addinvoice', '--amt', '100']));
  await viewer.locator('#wallet-btn').click();
  await viewer.getByRole('button', { name: 'Withdraw', exact: true }).click();
  await viewer.getByLabel('Paste a Lightning invoice').fill(invoice.payment_request);
  let inputCount = 0;
  let blanks = 0;
  viewer.on('request', req => {
    if (req.method() !== 'POST' || !req.url().endsWith('/v1/melt/bolt11')) return;
    const body = req.postDataJSON();
    inputCount = body.inputs.length;
    blanks = body.outputs.length;
  });
  await viewer.locator('#withdraw-pay-btn').click();
  await expect(viewer.locator('#wd-done')).toContainText('Payment sent');
  await viewer.reload();
  await viewer.locator('#wallet-btn').waitFor();
  const after = await restored(viewer);
  const fee = Math.ceil(inputCount * 100 / 1000); // verification keyset charges 100 ppk
  await evidence('nut13').text('output-counts.json', JSON.stringify({ issued, reserved, inputCount, fee, blanks, after }, null, 2));
  expect(inputCount).toBeGreaterThan(0);
  expect(after).toMatchObject({ exact: true, balance: 999 - 100 - fee });
  expect(after.next).toBe(reserved.next! + blanks);
  expect(after.signed).toBeGreaterThan(reserved.next!);
  expect(after.next).toBeGreaterThan(after.signed);
});

test('the streamer can restore its net receipt from deterministic outputs', async ({ viewer, tutor }) => {
  await fundViewer(viewer, 100);
  const invite = await startStream(tutor);
  await joinStream(viewer, invite);
  await expect(tutor.locator('#sats-received')).toHaveText('1', { timeout: 20_000 });
  await viewer.getByRole('button', { name: 'Leave', exact: true }).click();
  await tutor.locator('#summary-close-btn').click();
  await expect(tutor.locator('#bar-balance')).toHaveText('1 S');
  expect(await restored(tutor)).toEqual({ next: 1, signed: 1, exact: true, balance: 1 });
});

const home = 'https://consumer.localhost:5174/app';

// Deposit, pay a streamer, receive as a streamer and withdraw through the real app.
async function useWallet(wallet: Page, other: Page, balance: number) {
  await fundViewer(wallet, 1000, balance);
  await wallet.evaluate(async () => {
    const url = performance.getEntriesByType('resource').find(e => e.name.includes('/lib/cashu-wallet.ts'))!.name;
    await (await import(url)).preSplitProofs(2);
  });
  await joinStream(wallet, await startStream(other));
  await expect(other.locator('#sats-received')).toHaveText('2', { timeout: 35_000 });
  await wallet.getByRole('button', { name: 'Leave', exact: true }).click();
  await wallet.goto(home);
  await other.goto('https://producer.localhost:5174/app');
  await wallet.getByRole('button', { name: 'Start streaming', exact: true }).click();
  await wallet.locator('#rate').fill('2');
  await wallet.getByRole('button', { name: '10 s', exact: true }).click();
  await wallet.getByRole('button', { name: 'Start stream and get link', exact: true }).click();
  await expect(wallet.locator('#invite-url')).toContainText('/app?join=');
  await joinStream(other, (await wallet.locator('#invite-url').innerText()).trim());
  await expect(wallet.locator('#sats-received')).toHaveText('1', { timeout: 20_000 });
  await other.getByRole('button', { name: 'Leave', exact: true }).click();
  await wallet.locator('#summary-close-btn').click();
  await expect(wallet).toHaveURL(/\/app\/?$/);
  await wallet.locator('#wallet-btn').waitFor();
  const invoice = JSON.parse(await run('docker', ['exec', 'satstreamr-verify-lnd-customer', 'lncli', '--network=regtest', 'addinvoice', '--amt', '100']));
  await wallet.locator('#wallet-btn').click();
  await wallet.getByRole('button', { name: 'Withdraw', exact: true }).click();
  await wallet.getByLabel('Paste a Lightning invoice').fill(invoice.payment_request);
  await wallet.locator('#withdraw-pay-btn').click();
  await expect(wallet.locator('#wd-done')).toContainText('Payment sent');
  await wallet.locator('#wallet-close-btn').click();
  await other.goto('https://producer.localhost:5174/app');
}

async function holdings(page: Page) {
  return page.evaluate(async () => {
    const { proofs } = (await import('/src/lib/payment-journal.ts')).readWalletJournal();
    const signatures = proofs.map((p: { C: string }) => p.C).sort().join(',');
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(signatures));
    return { balance: proofs.reduce((sum: number, p: { amount: number }) => sum + p.amount, 0),
      digest: Array.from(new Uint8Array(digest)).join() };
  });
}

async function restore(page: Page, words: string) {
  await page.getByRole('button', { name: 'Restore a wallet' }).click();
  await page.getByLabel('12 recovery words, in order').fill(words);
  await page.getByRole('button', { name: 'Restore wallet', exact: true }).click();
}

test('a wallet restored from words on a second device stays usable and restorable on a third', async ({ viewer, tutor, page, browser, contextOptions }) => {
  test.setTimeout(300_000);
  await viewer.locator('#wallet-btn').waitFor();
  await fundViewer(tutor, 100);
  await useWallet(viewer, tutor, 0);
  const first = await holdings(viewer);
  expect(first.balance).toBeGreaterThan(880);
  expect(first.balance).toBeLessThan(896);
  const words = await recoveryWords(viewer);
  await viewer.context().close();

  await page.goto(home);
  await expect(page.locator('#bar-balance')).toHaveText('0 S');
  await page.route('**/v1/checkstate', route => route.abort('failed'), { times: 1 });
  await restore(page, words);
  const dialog = page.locator('#recovery');
  await expect(dialog.getByRole('alert')).toContainText('Nothing was changed', { timeout: 30_000 });
  await expect(page.locator('#bar-balance')).toHaveText('0 S');
  await page.getByLabel('Mint URL').fill('https://other.test');
  await dialog.getByRole('button', { name: 'Restore wallet', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('does not use that mint');
  await page.getByLabel('Mint URL').fill('http://127.0.0.1:13338');
  await dialog.getByRole('button', { name: 'Restore wallet', exact: true }).click();
  await expect(page.locator('#recovery-notice')).toContainText(`Wallet restored: ${first.balance} sats`, { timeout: 60_000 });
  expect((await holdings(page)).digest === first.digest).toBe(true);
  await page.reload();
  await expect(page.locator('#bar-balance')).toHaveText(`${first.balance} S`);
  await expect(page.getByRole('button', { name: 'Restore a wallet' })).toHaveCount(0);
  await useWallet(page, tutor, first.balance);
  const second = await holdings(page);
  expect(second.balance).toBeGreaterThan(first.balance + 850);
  await page.context().close();

  const context = await browser.newContext(contextOptions);
  try {
    const third = await context.newPage();
    await third.goto(home);
    await expect(third.locator('#bar-balance')).toHaveText('0 S');
    await restore(third, words);
    await expect(third.locator('#recovery-notice')).toContainText('Wallet restored', { timeout: 60_000 });
    expect((await holdings(third)).digest === second.digest).toBe(true);
    await third.reload();
    await expect(third.locator('#bar-balance')).toHaveText(`${second.balance.toLocaleString('en-US')} S`);
  } finally { await context.close(); }
  await evidence('nut13').text('restore.json', JSON.stringify({ first: first.balance, second: second.balance, exact: true }));
});

test('a paid deposit that collides with used counters is issued with new ones', async ({ viewer }) => {
  await viewer.locator('#wallet-btn').waitFor();
  await fundViewer(viewer, 100);
  await viewer.evaluate(async () => {
    const { updateWallet } = await import('/src/lib/wallet-store.ts');
    updateWallet((journal: { derivation: { next: Record<string, number> } }) => {
      for (const id of Object.keys(journal.derivation.next)) journal.derivation.next[id] = 0;
    });
  });
  const replies: number[] = [];
  viewer.on('response', r => {
    if (r.request().method() === 'POST' && r.url().endsWith('/v1/mint/bolt11')) replies.push(r.status());
  });
  await fundViewer(viewer, 100, 100);
  expect(replies).toEqual([400, 200]);
  expect(await restored(viewer)).toMatchObject({ exact: true, balance: 200 });
});

test('a new wallet asks to save its words, hides them on close and remembers the answer', async ({ viewer }) => {
  await viewer.setViewportSize({ width: 390, height: 844 });
  const card = viewer.locator('#wallet-recovery');
  await expect(card).toContainText('Write down 12 words');
  await evidence('nut13').page(viewer, 'recovery-card-390');
  const words = await recoveryWords(viewer);
  await expect(viewer.locator('#recovery-words')).toHaveCount(0);
  await viewer.reload();
  expect(await recoveryWords(viewer) === words).toBe(true);
  await viewer.getByRole('button', { name: 'Show recovery phrase' }).click();
  await expect(viewer.locator('#recovery')).toContainText('http://127.0.0.1:13338');
  await viewer.locator('#recovery-words').evaluate(list => { list.querySelectorAll('li').forEach(li => { li.textContent = 'example'; }); });
  await evidence('nut13').page(viewer, 'recovery-words-390');
  await viewer.getByRole('button', { name: 'I wrote them down' }).click();
  await viewer.reload();
  await expect(card).toContainText('can recover this wallet on another device');
  await viewer.getByRole('button', { name: 'Restore a wallet' }).click();
  await viewer.getByText('Advanced options').click();
  await evidence('nut13').page(viewer, 'restore-form-390');
  await viewer.keyboard.press('Escape');
  await expect(viewer.locator('#recovery')).toBeHidden();
});

// A wallet from a release without recovery phrases: real spendable proofs, no words.
async function makeLegacy(page: Page) {
  await page.evaluate(() => {
    const { derivation: _, ...journal } = JSON.parse(localStorage.getItem('satstreamr_wallet_proofs')!);
    localStorage.setItem('satstreamr_wallet_proofs', JSON.stringify({ ...journal, version: 1 }));
  });
  await page.reload();
}
const prepare = (page: Page) => page.evaluate(async () => {
  const url = performance.getEntriesByType('resource').find(e => e.name.includes('/lib/cashu-wallet.ts'))!.name;
  await (await import(url)).preSplitProofs(1);
});

test('an existing wallet moves its older sats to the phrase and restores them elsewhere', async ({ viewer, page }) => {
  test.setTimeout(120_000);
  await fundViewer(viewer, 1000);
  await prepare(viewer); // One-sat proofs beyond the size of a single swap.
  await makeLegacy(viewer);
  const balance = (await holdings(viewer)).balance;
  await expect(viewer.locator('#bar-balance')).toHaveText(`${balance} S`);
  await expect(viewer.locator('#uncovered')).toContainText(`${balance} sats are older`);
  const words = await recoveryWords(viewer);

  // New sats are covered from the start and are not swapped again.
  await fundViewer(viewer, 100, balance);
  await expect(viewer.locator('#uncovered')).toContainText(`${balance} sats are older`);

  let swaps = 0;
  await viewer.route('**/v1/swap', async route => {
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    return ++swaps === 1 ? route.abort('failed') : route.fulfill({ response });
  });
  await viewer.setViewportSize({ width: 390, height: 844 });
  await viewer.getByRole('button', { name: 'Cover older sats' }).click();
  const fee = Number((await viewer.locator('#migration-fee').innerText()).replace(/\D/g, ''));
  expect(fee).toBeGreaterThan(0);
  await evidence('nut13').page(viewer, 'migration-390');
  await viewer.getByRole('button', { name: 'Exchange', exact: true }).click();
  await expect(viewer.locator('#recovery').getByRole('alert')).toContainText('No sats were lost');
  await viewer.reload();
  await viewer.getByRole('button', { name: 'Recover preparation' }).click();
  await expect(viewer.locator('#pending-preparation')).toHaveCount(0);
  await viewer.getByRole('button', { name: 'Cover older sats' }).click();
  await viewer.getByRole('button', { name: 'Exchange', exact: true }).click();
  await expect(viewer.locator('#recovery-notice')).toContainText('now covered');
  await expect(viewer.locator('#uncovered')).toHaveCount(0);
  const migrated = await holdings(viewer);
  expect(migrated.balance).toBe(balance + 100 - fee);
  expect(swaps).toBe(2);
  await viewer.context().close();

  await page.goto(home);
  await restore(page, words);
  await expect(page.locator('#recovery-notice')).toContainText('Wallet restored', { timeout: 60_000 });
  expect((await holdings(page)).digest === migrated.digest).toBe(true);
  await evidence('nut13').text('migration.json', JSON.stringify({ before: balance, deposited: 100, fee, after: migrated.balance, swaps }));
});

test('a wallet of ten thousand small proofs gets its words and moves within browser storage limits', async ({ viewer }) => {
  test.setTimeout(240_000);
  await fundViewer(viewer, 20_000);
  await viewer.evaluate(async () => {
    const url = performance.getEntriesByType('resource').find(e => e.name.includes('/lib/cashu-wallet.ts'))!.name;
    await (await import(url)).preSplitProofs(2);
    // Release 0.4.1 stored a plain list.
    localStorage.setItem('satstreamr_wallet_proofs', JSON.stringify(JSON.parse(localStorage.getItem('satstreamr_wallet_proofs')!).proofs));
  });
  await viewer.reload();
  const before = await viewer.evaluate(() => {
    const raw = localStorage.getItem('satstreamr_wallet_proofs')!;
    const { proofs, derivation } = JSON.parse(raw);
    return { count: proofs.length, sats: proofs.reduce((s: number, p: { amount: number }) => s + p.amount, 0), listed: derivation?.uncovered.length, characters: raw.length };
  });
  expect(before.count).toBeGreaterThan(9900);
  expect(before.listed).toBe(before.count);
  await viewer.getByRole('button', { name: 'Cover older sats' }).click();
  await viewer.locator('#migration-fee').waitFor({ timeout: 60_000 });
  const fee = Number((await viewer.locator('#migration-fee').innerText()).replace(/\D/g, ''));
  await viewer.setViewportSize({ width: 390, height: 844 });
  await viewer.evaluate(() => {
    const seen: number[] = [];
    Object.assign(window, { seen });
    new MutationObserver(() => {
      const bar = document.querySelector<HTMLProgressElement>('#migration-progress');
      if (bar && bar.position >= 0 && seen.at(-1) !== bar.value) seen.push(bar.value);
    }).observe(document.querySelector('#recovery')!, { subtree: true, childList: true, attributes: true, characterData: true });
  });
  await viewer.getByRole('button', { name: 'Exchange', exact: true }).click();
  await expect(viewer.locator('#migration-progress')).toHaveAttribute('value', /./, { timeout: 60_000 });
  await evidence('nut13').page(viewer, 'migration-progress-390');
  await expect(viewer.locator('#recovery-notice')).toContainText('now covered', { timeout: 120_000 });
  const seen = await viewer.evaluate(() => (window as unknown as { seen: number[] }).seen);
  expect(seen.length).toBeGreaterThan(8);
  expect(seen).toEqual([...seen].sort((a, b) => a - b));
  const after = await holdings(viewer);
  expect(after.balance).toBe(before.sats - fee);
  await expect(viewer.locator('#uncovered')).toHaveCount(0);
  await evidence('nut13').text('large-migration.json', JSON.stringify({ before, fee, after: after.balance }));
});

test('sats already spent elsewhere do not block moving the rest', async ({ viewer, browser, contextOptions }) => {
  await fundViewer(viewer, 100);
  const copy = await viewer.evaluate(() => localStorage.getItem('satstreamr_wallet_proofs')!);
  // Spend one proof through a second profile that holds a copy.
  const context = await browser.newContext(contextOptions);
  const other = await context.newPage();
  await other.goto(home);
  await other.evaluate(raw => {
    const journal = JSON.parse(raw);
    journal.proofs = journal.proofs.filter((p: { amount: number }) => p.amount === 32);
    localStorage.setItem('satstreamr_wallet_proofs', JSON.stringify(journal));
  }, copy);
  await other.reload();
  await prepare(other);
  await context.close();
  await makeLegacy(viewer);
  await viewer.setViewportSize({ width: 390, height: 844 });
  await viewer.getByRole('button', { name: 'Cover older sats' }).click();
  await expect(viewer.locator('#migration-spent')).toContainText('32');
  await evidence('nut13').page(viewer, 'migration-spent-390');
  await viewer.getByRole('button', { name: 'Exchange', exact: true }).click();
  await expect(viewer.locator('#recovery-notice')).toContainText('32 sats had already been spent');
  await expect(viewer.locator('#uncovered')).toHaveCount(0);
  await expect(viewer.locator('#bar-balance')).toHaveText('67 S');
});
