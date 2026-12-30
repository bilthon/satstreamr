import { CashuMint, type Proof } from '@cashu/cashu-ts';
import { buildWallet } from './cashu-wallet.js';
import { getMintUrl } from './config.js';
import { allocatePlan } from './output-plan.js';
import { mintRequest, restoreOutputs, submitOutputs, unblind } from './mint-outputs.js';
import { readWalletJournal, type PendingDeposit } from './payment-journal.js';
import { requireWalletOwner } from './wallet-ownership.js';
import { updateWallet } from './wallet-store.js';

export const DEPOSIT_PENDING = 'Deposit not yet credited. Check pending deposits in the app. If you already paid, do not pay again.';
const settlements = new Map<string, Promise<Proof[]>>();

export async function requestMintQuote(amount: number): Promise<{ quote: string; invoice: string }> {
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error('Invalid deposit amount');
  const mint = getMintUrl();
  requireWalletOwner();
  const response = await mintRequest(fetch(`${mint}/v1/mint/quote/bolt11`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ amount, unit: 'sat' }),
  }));
  if (!response.ok) throw new Error(`requestMintQuote failed: HTTP ${response.status}`);
  const data: unknown = await mintRequest(response.json());
  if (!data || typeof data !== 'object' || !('quote' in data) || typeof data.quote !== 'string' || !data.quote
    || !('request' in data) || typeof data.request !== 'string' || !data.request) throw new Error('Invalid deposit quote');
  if (('amount' in data && data.amount !== amount) || ('unit' in data && data.unit !== 'sat')) throw new Error('Unexpected deposit terms');
  const quote = data.quote;
  updateWallet(journal => {
    const deposits = journal.deposits ??= [];
    if (deposits.some(item => item.mint === mint && item.quote === quote)) throw new Error('Duplicate deposit quote');
    deposits.push({ mint, quote, amount, plan: null });
  });
  return { quote, invoice: data.request };
}

export async function checkMintQuote(quote: string): Promise<{ paid: boolean; issued: boolean }> {
  const response = await mintRequest(fetch(`${getMintUrl()}/v1/mint/quote/bolt11/${encodeURIComponent(quote)}`, { cache: 'no-store' }));
  if (!response.ok) throw new Error(`checkMintQuote failed: HTTP ${response.status}`);
  const data: unknown = await mintRequest(response.json());
  if (!data || typeof data !== 'object') throw new Error('Invalid deposit status');
  if ('quote' in data && data.quote !== quote) throw new Error('Mismatched deposit quote');
  const state = 'state' in data ? data.state : undefined;
  const issued = state === 'ISSUED';
  const paid = issued || state === 'PAID' || (state === undefined && 'paid' in data && data.paid === true);
  return { paid, issued };
}

function sameDeposit(item: PendingDeposit, quote: string): boolean {
  return item.mint === getMintUrl() && item.quote === quote;
}

async function settle(quote: string, amount: number): Promise<Proof[]> {
  const pending = readWalletJournal().deposits?.find(item => sameDeposit(item, quote));
  if (!pending || pending.amount !== amount) throw new Error(DEPOSIT_PENDING);
  const mint = new CashuMint(pending.mint);
  // A rejected plan can never be signed for this quote, so a still-paid quote may use new outputs.
  let plan = pending.plan?.conflict ? null : pending.plan;
  let proofs = plan ? await restoreOutputs(mint, plan, []) : null;
  const status = await checkMintQuote(quote);
  if (proofs) {
    if (!status.issued) throw new Error(DEPOSIT_PENDING);
  } else {
    if (!status.paid || status.issued) throw new Error(DEPOSIT_PENDING);
    if (!plan) {
      const { mintKeys } = await mintRequest(buildWallet());
      plan = updateWallet(journal => {
        const current = journal.deposits?.find(item => sameDeposit(item, quote));
        if (!current || (current.plan && !current.plan.conflict) || current.amount !== amount) throw new Error(DEPOSIT_PENDING);
        current.plan = allocatePlan(journal, mintKeys, { amount });
        return current.plan;
      });
    }
    const outputs = plan.outputs.map(output => output.message);
    const result = await submitOutputs(plan, journal => journal.deposits?.find(item => sameDeposit(item, quote))?.plan,
      () => mint.mint({ quote, outputs }));
    proofs = unblind(plan, result.signatures);
  }
  const received = proofs;
  if (received.reduce((sum, proof) => sum + proof.amount, 0) !== amount) throw new Error(DEPOSIT_PENDING);
  const first = plan?.outputs[0]?.message.B_;
  updateWallet(journal => {
    const current = journal.deposits?.find(item => sameDeposit(item, quote));
    if (!first || current?.plan?.conflict || current?.plan?.outputs[0]?.message.B_ !== first) throw new Error(DEPOSIT_PENDING);
    journal.proofs.push(...received);
    journal.deposits = journal.deposits?.filter(item => item !== current) ?? [];
  });
  return received;
}

// Each rejected attempt moves past the counters it collided with.
async function settleWithFreshOutputs(quote: string, amount: number): Promise<Proof[]> {
  for (let attempt = 1; ; attempt++) {
    try { return await settle(quote, amount); }
    catch (error) {
      const pending = readWalletJournal().deposits?.find(item => sameDeposit(item, quote));
      if (attempt === 3 || !pending?.plan?.conflict) throw error;
    }
  }
}

export function mintProofsFromQuote(quote: string, amount: number): Promise<Proof[]> {
  const key = JSON.stringify([getMintUrl(), quote, amount]);
  const running = settlements.get(key);
  if (running) return running;
  const attempt = settleWithFreshOutputs(quote, amount).catch(() => { throw new Error(DEPOSIT_PENDING); })
    .finally(() => settlements.delete(key));
  settlements.set(key, attempt);
  return attempt;
}

export async function recoverDeposits(): Promise<void> {
  const deposits = readWalletJournal().deposits ?? [];
  for (const item of deposits) {
    if (item.mint !== getMintUrl()) continue;
    try { await mintProofsFromQuote(item.quote, item.amount); }
    catch { /* Each unresolved quote stays saved independently. */ }
  }
}
