// Regtest characterization, not a production retry policy. Run from the repository root.
import { chromium } from 'playwright';
import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

const dir = '.verify-evidence/nut13-counter-reuse';
const mint = 'http://127.0.0.1:13338';
const report = { base: execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim(), cases: [] };
let phase = 'setup';
const browser = await chromium.launch({ channel: 'chrome' });

async function profile(seed) {
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
  const page = await ctx.newPage();
  await page.goto('https://consumer.localhost:5174/app');
  await page.locator('#wallet-btn').waitFor();
  await page.evaluate(async ({ seed, mint }) => {
    const resources = performance.getEntriesByType('resource');
    const load = fragment => import(resources.find(e => e.name.includes(fragment)).name);
    const { getMintUrl } = await load('/lib/config.ts');
    if (getMintUrl() !== mint || localStorage.getItem('satstreamr_wallet_proofs')) throw new Error();
    const { CashuWallet, CashuMint } = await load('/deps/@cashu_cashu-ts.js');
    const client = new CashuMint(mint);
    const bytes = Uint8Array.from(seed);
    const wallet = new CashuWallet(client, { unit: 'sat', bip39seed: bytes });
    await wallet.loadMint();
    const id = wallet.keysets.find(k => k.active && k.unit === 'sat').id;
    if (!id.startsWith('00')) throw new Error();
    const keys = await wallet.getKeys(id);
    const { withVerificationSeed } = await load('/lib/output-plan.ts');
    const { readWalletJournal } = await load('/lib/payment-journal.ts');
    const { addProofs } = await load('/lib/wallet-store.ts');
    const { mintProofsFromQuote, requestMintQuote } = await load('/lib/deposit.ts');
    const { reservePreparation, settlePreparation } = await load('/lib/wallet-preparation.ts');
    const states = async proofs => (await wallet.checkProofsStates(proofs)).map(p => p.state);
    const restore = async counter => (await wallet.restore(counter, 1, { keysetId: id })).proofs;
    const balance = () => readWalletJournal().proofs.reduce((sum, p) => sum + p.amount, 0);
    Object.assign(window, { client, wallet, id, keys, bytes, withVerificationSeed, readWalletJournal, addProofs,
      mintProofsFromQuote, requestMintQuote, reservePreparation, settlePreparation, states, restore, balance });
  }, { seed, mint });
  return page;
}

async function pay(page, amount, appDeposit = false) {
  const invoice = await page.evaluate(async ({ amount, appDeposit }) => {
    window.terms = appDeposit ? await requestMintQuote(amount) : await wallet.createMintQuote(amount);
    return terms.invoice ?? terms.request;
  }, { amount, appDeposit });
  assert.ok(invoice.startsWith('lnbcrt'));
  const paid = execFileSync('bash', ['infra/verify/pay-invoice.sh', invoice], { encoding: 'utf8', stdio: 'pipe' });
  assert.ok(paid.includes('Payment status: SUCCEEDED'));
  assert.equal(await page.evaluate(async () => (await wallet.checkMintQuote(terms.quote)).state), 'PAID');
}

async function observe(page, endpoint, action) {
  const reply = page.waitForResponse(r => r.url() === mint + endpoint && r.request().method() === 'POST', { timeout: 15000 });
  const [response, outcome] = await Promise.all([reply, action()]);
  const body = await response.json().catch(() => ({}));
  const alreadySigned = /already.*signed/i.test(body.detail ?? '');
  return { http: response.status(), code: Number.isInteger(body.code) ? body.code : null, alreadySigned, outcome };
}

async function run(kind, amount, spendFirst = false) {
  phase = `${kind} ${amount}: profiles`;
  const seed = [...randomBytes(64)];
  const a = await profile(seed);
  const b = await profile(seed);
  await b.evaluate(() => withVerificationSeed(bytes, 'create', async () => {}));
  const swap = kind === 'swap';
  const record = { kind, firstAmount: 16, secondAmount: amount, spendFirst };
  phase = `${kind}: fund`;
  await pay(a, 16);
  await pay(b, swap ? 17 : amount, !swap);
  // B scans while A has a paid quote but has not submitted issuance. A commits before B submits.
  record.scanBefore = await b.evaluate(async () => (await restore(0)).length);
  assert.equal(record.scanBefore, 0);
  phase = `${kind}: first issuance`;
  await a.evaluate(async spendFirst => {
    const first = await wallet.mintProofs(16, terms.quote, { counter: 0, keysetId: id });
    if (spendFirst) await wallet.swap(15, first, { counter: 10, keysetId: id });
  }, spendFirst);
  record.priorState = await b.evaluate(async () => states(await restore(0)));
  assert.deepEqual(record.priorState, [spendFirst ? 'SPENT' : 'UNSPENT']);
  phase = `${kind}: second submission`;
  if (swap) {
    record.inputs = await b.evaluate(async () => {
      window.inputsForSwap = await wallet.mintProofs(17, terms.quote, { counter: 20, keysetId: id });
      if (wallet.getFeesForProofs(inputsForSwap) !== 1) throw new Error();
      await withVerificationSeed(bytes, 'resume', async () => {
        addProofs(inputsForSwap);
        window.pendingSwap = reservePreparation(inputsForSwap, [16], keys, 16, 1, 1);
      });
      return { amounts: inputsForSwap.map(p => p.amount), before: await states(inputsForSwap) };
    });
  }
  record.second = await observe(b, swap ? '/v1/swap' : '/v1/mint/bolt11', () => b.evaluate(async ({ swap, amount }) => {
    try {
      if (swap) await settlePreparation(wallet, pendingSwap, false);
      else await withVerificationSeed(bytes, 'resume', () => mintProofsFromQuote(terms.quote, amount));
      return 'accepted';
    } catch (error) {
      if (error.message.startsWith('Deposit not yet') || error.message.startsWith('Wallet preparation pending')) return 'pending';
      throw error;
    }
  }, { swap, amount }));
  phase = `${kind}: compare app recovery with mint`;
  record.beforeRecovery = await b.evaluate(async swap => ({ balance: balance(),
    ...(swap ? { states: await states(inputsForSwap) } : { quote: (await wallet.checkMintQuote(terms.quote)).state }),
  }), swap);
  record.afterRecovery = await b.evaluate(async ({ swap, amount }) => {
    let outcome = 'accepted';
    try {
      if (swap) await settlePreparation(wallet, pendingSwap, true);
      else await mintProofsFromQuote(terms.quote, amount);
    } catch { outcome = 'pending'; }
    const prior = (await restore(0))[0];
    const journal = readWalletJournal();
    const matchesPrior = journal.proofs.some(p => p.secret === prior.secret && p.C === prior.C && p.amount === prior.amount);
    return { outcome, balance: balance(), matchesPrior, creditedStates: await states(journal.proofs),
      pending: swap ? !!journal.preparation : !!journal.deposits?.length,
      ...(swap ? { states: await states(inputsForSwap) } : { quote: (await wallet.checkMintQuote(terms.quote)).state }) };
  }, { swap, amount });
  if (!swap && record.afterRecovery.quote === 'PAID' && record.second.http >= 400) {
    phase = `${kind}: same paid quote with fresh output`;
    // Independent SDK control only. Never replace a pending plan in the application.
    record.control = await observe(b, '/v1/mint/bolt11', () => b.evaluate(async amount => {
      try {
        const proofs = await wallet.mintProofs(amount, terms.quote, { counter: 1, keysetId: id });
        return { quote: (await wallet.checkMintQuote(terms.quote)).state, states: await states(proofs),
          amount: proofs.reduce((sum, p) => sum + p.amount, 0), distinct: proofs[0].secret !== (await restore(0))[0].secret };
      } catch { return 'failed'; }
    }, amount));
  }
  phase = `${kind}: reload`;
  await b.reload();
  await b.locator('#wallet-btn').waitFor();
  record.reload = await b.evaluate(() => ({
    displayedSats: Number(document.querySelector('#bar-balance').textContent.replace(/[^0-9]/g, '')),
    deposits: JSON.parse(localStorage.getItem('satstreamr_wallet_proofs')).deposits?.length ?? 0,
    preparation: !!JSON.parse(localStorage.getItem('satstreamr_wallet_proofs')).preparation,
  }));
  await a.context().close();
  await b.context().close();
  report.cases.push(record);
  console.log(JSON.stringify(record));
}

try {
  await mkdir(dir, { recursive: true });
  report.sdk = JSON.parse(await readFile('frontend/node_modules/@cashu/cashu-ts/package.json', 'utf8')).version;
  report.mint = (await (await fetch(mint + '/v1/info')).json()).version;
  assert.equal(report.mint, 'Nutshell/0.19.2');
  await run('deposit', 16);
  await run('swap', 16);
  await run('deposit', 8);
  await run('deposit', 16, true);
  phase = 'save';
  await writeFile(`${dir}/result.json`, JSON.stringify(report, null, 2) + '\n');
  phase = 'validate mint behavior';
  for (const sample of report.cases) {
    assert.equal(sample.second.http, 400);
    assert.equal(sample.second.code, 11003);
    assert.equal(sample.beforeRecovery.balance, 0);
    if (sample.kind === 'swap') {
      assert.deepEqual(sample.inputs.before, ['UNSPENT', 'UNSPENT']);
      assert.deepEqual(sample.beforeRecovery.states, sample.inputs.before);
      assert.deepEqual(sample.afterRecovery.states, sample.inputs.before);
    } else {
      assert.equal(sample.beforeRecovery.quote, 'PAID');
      assert.equal(sample.afterRecovery.quote, 'PAID');
      assert.equal(sample.control.http, 200);
      assert.deepEqual(sample.control.outcome, { quote: 'ISSUED', states: ['UNSPENT'], amount: sample.secondAmount, distinct: true });
    }
  }
  const unsafe = report.cases.filter(c => c.afterRecovery.matchesPrior || !c.afterRecovery.pending || c.reload.displayedSats !== 0);
  console.log(`Mint checks passed. Incorrect recoveries: ${unsafe.length}/${report.cases.length}`);
  if (unsafe.length) process.exitCode = 2;
} catch (error) {
  console.error('Experiment incomplete at:', phase, error.name, error.stack?.split('\n').find(line => line.includes('counter-reuse.mjs:'))?.match(/counter-reuse.mjs:\d+/)?.[0]);
  process.exitCode = 1;
} finally { await browser.close(); }
