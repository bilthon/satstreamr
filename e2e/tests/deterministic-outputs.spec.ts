import type { Page } from '@playwright/test';
import { test, expect } from '../support/fixtures';
import { fundViewer, joinStream, startStream } from '../support/session';
import { payInvoice, run } from '../support/stack';
import { evidence } from '../support/evidence';

test.use({ trace: 'off', screenshot: 'off', video: 'off' });

// Disposable contexts only. The clean-profile test transfers only the words in memory.
async function unlock(page: Page, mode: 'create' | 'resume') {
  await page.evaluate(async mode => {
    const vault = await import('/src/lib/seed-vault.ts');
    const url = performance.getEntriesByType('resource').find(e => e.name.includes('/lib/output-plan.ts'))!.name;
    const { withVerificationSeed } = await import(url);
    const password = 'disposable regtest only';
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
  }, mode);
}

async function reconcile(page: Page) {
  return page.evaluate(async () => {
    const { revealPhrase } = await import('/src/lib/seed-vault.ts');
    const { reconcileProofs } = await import('/src/lib/proof-reconciliation.ts');
    return reconcileProofs(await revealPhrase('disposable regtest only'));
  });
}

test('reconciliation credits a lost deposit reply once using the original plan and no new issuance', async ({ viewer }) => {
  test.setTimeout(120_000);
  await viewer.locator('#wallet-btn').waitFor();
  await unlock(viewer, 'create');
  let issued = 0;
  await viewer.route('**/v1/mint/bolt11', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    issued++;
    await route.abort('failed');
  });
  await viewer.locator('#wallet-btn').click();
  await viewer.getByRole('button', { name: 'Deposit', exact: true }).click();
  await viewer.getByLabel('Amount to deposit').fill('100');
  await viewer.getByRole('button', { name: 'Get invoice', exact: true }).click();
  const code = viewer.locator('#dep-invoice code');
  await expect(code).toHaveText(/^lnbcrt[0-9a-z]+$/);
  expect((await payInvoice((await code.innerText()).trim())).includes('Payment status: SUCCEEDED')).toBe(true);
  await expect(viewer.locator('#dep-err')).toContainText('Check pending deposits', { timeout: 15_000 });
  await expect(viewer.locator('#bar-balance')).toHaveText('0 S');
  const first = await reconcile(viewer);
  expect(first).toMatchObject({ credited: 100, existing: 0, unverified: 0 });
  await expect(viewer.locator('#bar-balance')).toHaveText('100 S');
  const repeat = await reconcile(viewer);
  expect(repeat).toMatchObject({ credited: 0, existing: 100, unverified: 0 });
  await viewer.reload();
  await expect(viewer.locator('#bar-balance')).toHaveText('100 S');
  await expect(viewer.locator('#pending-deposits')).toHaveCount(0);
  expect(issued).toBe(1);
  await evidence('nut13').text('deposit-reconciliation.json', JSON.stringify({ issued, first, repeat }));
});

test('a delivered but unspent token stays reserved, even during recovery with words alone', async ({ viewer, tutor, page }) => {
  test.setTimeout(150_000);
  await viewer.locator('#wallet-btn').waitFor();
  await unlock(viewer, 'create');
  await fundViewer(viewer, 100);
  await viewer.evaluate(async () => {
    const url = performance.getEntriesByType('resource').find(e => e.name.includes('/lib/cashu-wallet.ts'))!.name;
    await (await import(url)).preSplitProofs(2);
  });
  await tutor.route('**/v1/swap', route => route.abort('failed'));
  await joinStream(viewer, await startStream(tutor));
  await expect(viewer.locator('#mint-grace-status')).toBeVisible({ timeout: 20_000 });
  await viewer.getByRole('button', { name: 'Leave', exact: true }).click();
  for (const participant of [viewer, tutor]) {
    await participant.locator('#summary-close-btn').click();
    await expect(participant.locator('#stream-payments')).toContainText('2 sats');
  }
  const original = await reconcile(viewer);
  expect(original).toMatchObject({ credited: 0, existing: 97, held: 2, unverified: 0 });
  await expect(viewer.locator('#bar-balance')).toHaveText('97 S');
  const words = await viewer.evaluate(async () => (await import('/src/lib/seed-vault.ts')).revealPhrase('disposable regtest only'));
  await page.goto('https://consumer.localhost:5174/app');
  await expect(page.locator('#bar-balance')).toHaveText('0 S');
  const clean = await page.evaluate(async phrase => {
    const { reconcileProofs } = await import('/src/lib/proof-reconciliation.ts');
    const totals = await reconcileProofs(phrase);
    return { ...totals, empty: !localStorage.getItem('satstreamr_wallet_proofs') };
  }, words);
  expect(clean).toMatchObject({ credited: 0, existing: 0, unverified: 99, empty: true });
  await tutor.unroute('**/v1/swap');
  await tutor.locator('#stream-payments').getByRole('button').click();
  await expect(tutor.locator('#bar-balance')).toHaveText('1 S');
  const settled = await reconcile(viewer);
  expect(settled).toMatchObject({ credited: 0, existing: 97, held: 0, spent: original.spent + 2 });
  await expect(viewer.locator('#stream-payments')).toContainText('2 sats');
  await evidence('nut13').text('delivery-reconciliation.json', JSON.stringify({ original, clean, settled }));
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

test('discover mixed wallet history from words alone after closing the source profile', async ({ viewer, tutor, page }) => {
  test.setTimeout(180_000);
  const home = 'https://consumer.localhost:5174/app';
  await viewer.locator('#wallet-btn').waitFor();
  await unlock(viewer, 'create');
  await fundViewer(viewer, 1000);
  await viewer.evaluate(async () => {
    const url = performance.getEntriesByType('resource').find(e => e.name.includes('/lib/cashu-wallet.ts'))!.name;
    await (await import(url)).preSplitProofs(2);
  });
  await fundViewer(tutor, 100);
  await joinStream(viewer, await startStream(tutor));
  await expect(tutor.locator('#sats-received')).toHaveText('2', { timeout: 35_000 });
  await viewer.getByRole('button', { name: 'Leave', exact: true }).click();
  await viewer.goto(home);
  await expect(viewer.locator('#bar-balance')).toHaveText('995 S');

  // Reverse roles without changing the source wallet origin.
  await tutor.goto('https://producer.localhost:5174/app');
  await viewer.getByRole('button', { name: 'Start streaming', exact: true }).click();
  await viewer.locator('#rate').fill('2');
  await viewer.getByRole('button', { name: '10 s', exact: true }).click();
  await viewer.getByRole('button', { name: 'Start stream and get link', exact: true }).click();
  await expect(viewer.locator('#invite-url')).toContainText('/app?join=');
  await unlock(viewer, 'resume');
  await joinStream(tutor, (await viewer.locator('#invite-url').innerText()).trim());
  await expect(viewer.locator('#sats-received')).toHaveText('1', { timeout: 20_000 });
  await tutor.getByRole('button', { name: 'Leave', exact: true }).click();
  await viewer.locator('#summary-close-btn').click();
  await expect(viewer.locator('#bar-balance')).toHaveText('996 S');
  await unlock(viewer, 'resume');
  const invoice = JSON.parse(await run('docker', ['exec', 'satstreamr-verify-lnd-customer', 'lncli', '--network=regtest', 'addinvoice', '--amt', '100']));
  await viewer.locator('#wallet-btn').click();
  await viewer.getByRole('button', { name: 'Withdraw', exact: true }).click();
  await viewer.getByLabel('Paste a Lightning invoice').fill(invoice.payment_request);
  await viewer.locator('#withdraw-pay-btn').click();
  await expect(viewer.locator('#wd-done')).toContainText('Payment sent');
  const original = await viewer.evaluate(async () => {
    const { proofs } = (await import('/src/lib/payment-journal.ts')).readWalletJournal();
    const signatures = proofs.map((p: { C: string }) => p.C).sort().join(',');
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(signatures));
    const balance = proofs.reduce((sum: number, p: { amount: number }) => sum + p.amount, 0);
    return { balance, digest: Array.from(new Uint8Array(digest)) };
  });
  expect(original.balance).toBeGreaterThan(0);
  expect(original.balance).toBeLessThan(896);
  const words = await viewer.evaluate(async () => (await import('/src/lib/seed-vault.ts')).revealPhrase('disposable regtest only'));
  await viewer.context().close();

  await page.goto(home);
  await expect(page.locator('#bar-balance')).toHaveText('0 S');
  await page.route('**/v1/checkstate', route => route.abort('failed'), { times: 1 });
  const interrupted = await page.evaluate(async phrase => {
    const { discoverProofs } = await import('/src/lib/proof-discovery.ts');
    try { await discoverProofs(phrase); }
    catch (error) { return error instanceof Error && error.message.startsWith('Discovery incomplete'); }
    return false;
  }, words);
  expect(interrupted).toBe(true);
  const result = await page.evaluate(async phrase => {
    const { discoverProofs } = await import('/src/lib/proof-discovery.ts');
    const clean = () => !localStorage.getItem('satstreamr_wallet_proofs') && !localStorage.getItem('satstreamr_seed_preview');
    if (!clean()) throw new Error('Expected empty wallet');
    const { findings, endExclusive } = await discoverProofs(phrase);
    const sums = { UNSPENT: 0, PENDING: 0, SPENT: 0 };
    const signatures: string[] = [];
    for (const { proof, state } of findings) {
      sums[state as keyof typeof sums] += proof.amount;
      if (state === 'UNSPENT') signatures.push(proof.C);
    }
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(signatures.sort().join(',')));
    return { digest: Array.from(new Uint8Array(digest)), clean: clean(), endExclusive, signed: findings.length, ...sums };
  }, words);
  const { digest, ...totals } = result;
  const exact = digest.every((byte, i) => byte === original.digest[i]);
  await evidence('nut13').text('discovery.json', JSON.stringify({ expected: original.balance, exact, totals }, null, 2));
  expect(exact).toBe(true);
  expect(totals).toMatchObject({ clean: true, UNSPENT: original.balance, PENDING: 0 });
  expect(result.SPENT).toBeGreaterThan(1000);
  await expect(page.locator('#bar-balance')).toHaveText('0 S');
});
