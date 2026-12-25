import { getDecodedToken, type Proof } from '@cashu/cashu-ts';
import { checkMintQuote, creditDeposit } from './deposit.js';
import { readWalletJournal, type ClaimPlan, type PendingDeposit, type WalletJournal } from './payment-journal.js';
import { discoverProofs, type SearchWindow } from './proof-discovery.js';
import { requireWalletOwner } from './wallet-ownership.js';
import { updateWallet } from './wallet-store.js';

const conflict = 'Wallet evidence conflicts. No recovery credit applied.';
const changed = 'Wallet changed during discovery. Retry reconciliation.';

function reservations(journal: WalletJournal) {
  const held = new Set<string>();
  const hold = (proofs: Proof[]) => proofs.forEach(p => held.add(p.secret));
  const holdPlan = (plan?: ClaimPlan | null) => plan?.outputs.forEach(o => held.add(secretOf(o.secret)));
  for (const operation of [journal.preparation, journal.withdrawal]) {
    if (operation) { hold(operation.inputs); holdPlan(operation.plan); }
  }
  for (const receipt of Object.values(journal.receipts)) {
    if (receipt.kind === 'pending') holdPlan(receipt.plan);
  }
  for (const { pending } of Object.values(journal.outgoing)) {
    if (!pending) continue;
    try {
      const { mint, unit, proofs }: { mint: string; unit?: string; proofs: Proof[] } = getDecodedToken(pending.token);
      if (mint !== journal.derivation?.mint || (unit && unit !== 'sat') || !proofs.length
        || proofs.reduce((sum, p) => sum + p.amount, 0) !== pending.amount) throw new Error();
      hold(proofs);
    } catch { throw new Error(conflict); }
  }
  return held;
}

function secretOf(bytes: number[]) {
  return new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(bytes));
}

// Only the original live journal can authorize a credit. A scan cannot establish
// ownership of a bearer proof, even when the mint still reports it as unspent.
export async function reconcileProofs(words: string, window?: SearchWindow) {
  requireWalletOwner();
  const before = readWalletJournal();
  const { findings, mint, seedId, start, endExclusive } = await discoverProofs(words, window);
  const totals = { start, endExclusive, spent: 0, pending: 0, unverified: 0, held: 0, existing: 0, credited: 0 };
  const state = before.derivation;
  if (state && (state.seedId !== seedId || state.mint !== mint)) throw new Error(conflict);
  const held = state ? reservations(before) : new Set<string>();
  const existing = new Map(before.proofs.map(p => [p.secret, p]));
  if (state && existing.size !== before.proofs.length) throw new Error(conflict);
  const seen = new Set<string>();
  const candidates = new Map<string, typeof findings[number]>();
  for (const finding of findings) {
    const { proof, counter } = finding;
    if (seen.has(proof.secret)) throw new Error(conflict);
    seen.add(proof.secret);
    if (state && counter >= (state.next[proof.id] ?? 0)) throw new Error(conflict);
    const local = state && existing.get(proof.secret);
    if (local && (local.C !== proof.C || local.id !== proof.id || local.amount !== proof.amount
      || finding.state !== 'UNSPENT' || held.has(proof.secret))) throw new Error(conflict);
    if (finding.state === 'SPENT') totals.spent += proof.amount;
    else if (finding.state === 'PENDING') totals.pending += proof.amount;
    else if (held.has(proof.secret)) totals.held += proof.amount;
    else if (local) totals.existing += proof.amount;
    else {
      totals.unverified += proof.amount;
      candidates.set(finding.blinded, finding);
    }
  }

  const credits: { deposit: PendingDeposit; proofs: Proof[] }[] = [];
  const deposits = state ? before.deposits ?? [] : [];
  const planned = new Set<string>();
  const quotes = new Set<string>();
  for (const { plan, quote } of deposits) {
    if (quotes.has(quote)) throw new Error(conflict);
    quotes.add(quote);
    for (const { message } of plan?.outputs ?? []) {
      if (planned.has(message.B_)) throw new Error(conflict);
      planned.add(message.B_);
    }
  }
  for (const deposit of deposits) {
    const { quote, plan } = deposit;
    if (!plan || deposit.mint !== mint || plan.keys.unit !== 'sat') continue;
    const proofs: Proof[] = [];
    for (const { message, secret } of plan.outputs) {
      const match = candidates.get(message.B_);
      if (!match) break;
      const { proof } = match;
      if (proof.id !== message.id || proof.id !== plan.keys.id || proof.amount !== message.amount
        || proof.secret !== secretOf(secret)) throw new Error(conflict);
      proofs.push(proof);
    }
    if (proofs.length !== plan.outputs.length || !(await checkMintQuote(quote)).issued) continue;
    credits.push({ deposit, proofs });
  }
  requireWalletOwner();
  function ensureUnchanged(current: WalletJournal) {
    if (JSON.stringify(current) !== JSON.stringify(before)) throw new Error(changed);
  }
  if (!credits.length) ensureUnchanged(readWalletJournal());
  else updateWallet(journal => {
    ensureUnchanged(journal);
    for (const { deposit, proofs } of credits) {
      creditDeposit(journal, deposit, proofs);
      totals.credited += deposit.amount;
      totals.unverified -= deposit.amount;
    }
  });
  return totals;
}
