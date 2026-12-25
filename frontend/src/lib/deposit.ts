import { CashuMint, type Proof } from '@cashu/cashu-ts';
import { buildWallet } from './cashu-wallet.js';
import { getMintUrl } from './config.js';
import { allocatePlan } from './output-plan.js';
import { mintRequest, restoreOutputs, unblind } from './mint-outputs.js';
import { readWalletJournal, type PendingDeposit, type WalletJournal } from './payment-journal.js';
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
  let plan = pending.plan;
  let proofs = plan ? await restoreOutputs(mint, plan) : null;
  if (!proofs) {
    const status = await checkMintQuote(quote);
    if (!status.paid || status.issued) throw new Error(DEPOSIT_PENDING);
    if (!plan) {
      const { mintKeys } = await mintRequest(buildWallet());
      plan = updateWallet(journal => {
        const current = journal.deposits?.find(item => sameDeposit(item, quote));
        if (!current || current.plan || current.amount !== amount) throw new Error(DEPOSIT_PENDING);
        current.plan = allocatePlan(journal, mintKeys, { amount });
        return current.plan;
      });
    }
    requireWalletOwner();
    const result = await mintRequest(mint.mint({ quote, outputs: plan.outputs.map(output => output.message) }));
    proofs = unblind(plan, result.signatures);
  }
  const received = proofs;
  updateWallet(journal => creditDeposit(journal, { ...pending, plan }, received));
  return received;
}

export function creditDeposit(journal: WalletJournal, pending: PendingDeposit, received: Proof[]): void {
  const current = journal.deposits?.find(item => sameDeposit(item, pending.quote));
  if (!current?.plan || current.amount !== pending.amount || current.mint !== pending.mint
    || current.plan.outputs.length !== received.length || pending.plan?.outputs.length !== received.length
    || current.plan.outputs.some((o, i) => o.message.B_ !== pending.plan?.outputs[i]?.message.B_)
    || received.reduce((sum, proof) => sum + proof.amount, 0) !== current.amount) throw new Error(DEPOSIT_PENDING);
  journal.proofs.push(...received);
  journal.deposits = journal.deposits?.filter(item => item !== current) ?? [];
}

export function mintProofsFromQuote(quote: string, amount: number): Promise<Proof[]> {
  const key = JSON.stringify([getMintUrl(), quote, amount]);
  const running = settlements.get(key);
  if (running) return running;
  const attempt = settle(quote, amount).catch(() => { throw new Error(DEPOSIT_PENDING); })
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
