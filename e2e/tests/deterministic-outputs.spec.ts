import type { Page } from '@playwright/test';
import { test, expect } from '../support/fixtures';
import { fundViewer, joinStream, startStream } from '../support/session';
import { run } from '../support/stack';
import { evidence } from '../support/evidence';

test.use({ trace: 'off', screenshot: 'off', video: 'off' });

// Disposable contexts only. The clean-profile test transfers only the words in memory.
async function unlock(page: Page, mode: 'create' | 'resume', password = 'disposable regtest only') {
  await page.evaluate(async ({ mode, password }) => {
    const vault = await import('/src/lib/seed-vault.ts');
    const url = performance.getEntriesByType('resource').find(e => e.name.includes('/lib/output-plan.ts'))!.name;
    const { withVerificationSeed } = await import(url);
    if (mode === 'create') {
      const draft = vault.createSeedDraft();
      await draft.save(draft.phrase, password, new AbortController().signal);
    }
    await new Promise<void>((ready, reject) => {
      vault.withWalletSeed(password, (seed: Uint8Array) => withVerificationSeed(seed, mode, () =>
        new Promise<void>(resolve => {
          window.addEventListener('pagehide', () => resolve(), { once: true });
          ready();
        }))).catch(() => reject(new Error('Cannot unlock test wallet')));
    });
  }, { mode, password });
}

test('clean discovery finds a paid deposit across the old 1200-counter boundary', async ({ viewer, page }) => {
  test.setTimeout(120_000);
  await viewer.locator('#wallet-btn').waitFor();
  await unlock(viewer, 'create');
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
  const words = await viewer.evaluate(async () => (await import('/src/lib/seed-vault.ts')).revealPhrase('disposable regtest only'));
  await viewer.context().close();
  await page.goto('https://consumer.localhost:5174/app');
  const coverage = await page.evaluate(async phrase => {
    const { discoverProofs } = await import('/src/lib/proof-discovery.ts');
    const narrow = await discoverProofs(phrase, { gapLimit: 1199 });
    const { findings, endExclusive } = await discoverProofs(phrase);
    let unspent = 0;
    for (const { proof, state } of findings) if (state === 'UNSPENT') unspent += proof.amount;
    return { narrow: narrow.findings.length, signed: findings.length, unspent, ends: Object.values(endExclusive),
      clean: !localStorage.getItem('satstreamr_wallet_proofs') };
  }, words);
  expect(coverage).toMatchObject({ narrow: 0, signed: 3, unspent: 100, clean: true });
  expect(coverage.ends).toContain(3202);
  await evidence('nut13').text('gap-limit.json', JSON.stringify(coverage));
});

async function restored(page: Page) {
  return page.evaluate(async () => {
    const { withWalletSeed } = await import('/src/lib/seed-vault.ts');
    const { getMintUrl } = await import('/src/lib/config.ts');
    const { readWalletJournal } = await import('/src/lib/payment-journal.ts');
    const sdk = performance.getEntriesByType('resource').find(e => e.name.includes('/deps/@cashu_cashu-ts.js'))!.name;
    const { CashuMint, CashuWallet } = await import(sdk);
    return withWalletSeed('disposable regtest only', async (seed: Uint8Array) => {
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
  });
}

test('deterministic issuance, interrupted preparation and Lightning change share a durable counter', async ({ viewer }) => {
  await viewer.locator('#wallet-btn').waitFor();
  await unlock(viewer, 'create');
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
  await unlock(viewer, 'resume');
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
  await unlock(tutor, 'create');
  await joinStream(viewer, invite);
  await expect(tutor.locator('#sats-received')).toHaveText('1', { timeout: 20_000 });
  await viewer.getByRole('button', { name: 'Leave', exact: true }).click();
  await tutor.locator('#summary-close-btn').click();
  await expect(tutor.locator('#bar-balance')).toHaveText('1 S');
  expect(await restored(tutor)).toEqual({ next: 1, signed: 1, exact: true, balance: 1 });
});

const home = 'https://consumer.localhost:5174/app';

// Deposit, pay a streamer, receive as a streamer and withdraw through the real app.
async function useWallet(wallet: Page, other: Page, password: string, balance: number) {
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
  await unlock(wallet, 'resume', password);
  await joinStream(other, (await wallet.locator('#invite-url').innerText()).trim());
  await expect(wallet.locator('#sats-received')).toHaveText('1', { timeout: 20_000 });
  await other.getByRole('button', { name: 'Leave', exact: true }).click();
  await wallet.locator('#summary-close-btn').click();
  await expect(wallet).toHaveURL(/\/app\/?$/);
  await wallet.locator('#wallet-btn').waitFor();
  await unlock(wallet, 'resume', password);
  const invoice = JSON.parse(await run('docker', ['exec', 'satstreamr-verify-lnd-customer', 'lncli', '--network=regtest', 'addinvoice', '--amt', '100']));
  await wallet.locator('#wallet-btn').click();
  await wallet.getByRole('button', { name: 'Withdraw', exact: true }).click();
  await wallet.getByLabel('Paste a Lightning invoice').fill(invoice.payment_request);
  await wallet.locator('#withdraw-pay-btn').click();
  await expect(wallet.locator('#wd-done')).toContainText('Payment sent');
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

function restore(page: Page, words: string, password: string) {
  return page.evaluate(async ({ words, password }) => {
    const { restoreWallet } = await import('/src/lib/wallet-restore.ts');
    try { return await restoreWallet({ words, password, mint: 'http://127.0.0.1:13338' }); }
    catch (error) { return error instanceof Error ? error.message : 'failed'; }
  }, { words, password });
}

test('a wallet restored from words on a second device stays usable and restorable on a third', async ({ viewer, tutor, page, browser, contextOptions }) => {
  test.setTimeout(300_000);
  await viewer.locator('#wallet-btn').waitFor();
  await unlock(viewer, 'create');
  await fundViewer(tutor, 100);
  await useWallet(viewer, tutor, 'disposable regtest only', 0);
  const first = await holdings(viewer);
  expect(first.balance).toBeGreaterThan(880);
  expect(first.balance).toBeLessThan(896);
  const words = await viewer.evaluate(async () => (await import('/src/lib/seed-vault.ts')).revealPhrase('disposable regtest only'));
  await viewer.context().close();

  const password = 'second device password';
  await page.goto(home);
  await expect(page.locator('#bar-balance')).toHaveText('0 S');
  await page.route('**/v1/checkstate', route => route.abort('failed'), { times: 1 });
  expect(await restore(page, words, password)).toContain('Discovery incomplete');
  expect(await page.evaluate(() => localStorage.getItem('satstreamr_wallet_proofs') ?? localStorage.getItem('satstreamr_seed_preview'))).toBeNull();
  expect(await restore(page, words, password)).toEqual({ restored: first.balance, pending: 0 });
  expect((await holdings(page)).digest === first.digest).toBe(true);
  await page.reload();
  await expect(page.locator('#bar-balance')).toHaveText(`${first.balance} S`);
  await unlock(page, 'resume', password);
  await useWallet(page, tutor, password, first.balance);
  const second = await holdings(page);
  expect(second.balance).toBeGreaterThan(first.balance + 850);
  await page.context().close();

  const context = await browser.newContext(contextOptions);
  try {
    const third = await context.newPage();
    await third.goto(home);
    await expect(third.locator('#bar-balance')).toHaveText('0 S');
    expect(await restore(third, words, 'third device password')).toEqual({ restored: second.balance, pending: 0 });
    expect((await holdings(third)).digest === second.digest).toBe(true);
    await third.reload();
    await expect(third.locator('#bar-balance')).toHaveText(`${second.balance.toLocaleString('en-US')} S`);
  } finally { await context.close(); }
  await evidence('nut13').text('restore.json', JSON.stringify({ first: first.balance, second: second.balance, exact: true }));
});

test('a paid deposit that collides with used counters is issued with new ones', async ({ viewer }) => {
  await viewer.locator('#wallet-btn').waitFor();
  await unlock(viewer, 'create');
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
