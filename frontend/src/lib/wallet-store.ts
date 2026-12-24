/**
 * wallet-store.ts
 *
 * localStorage-backed Cashu proof storage for satstreamr.
 *
 * All Cashu proofs are persisted under a single localStorage key so that the
 * wallet balance survives tab close and browser restarts.
 *
 * Key: satstreamr_wallet_proofs
 * Value: versioned wallet journal. Legacy Proof[] values migrate on first write.
 *
 * Prepared payments live in satstreamr_wallet_chunks as groups of secrets.
 * The proofs themselves stay in the proof list, so the balance includes them
 * until a payment takes the group.
 */

import { requireWalletOwner } from './wallet-ownership.js';
import type { Proof } from '@cashu/cashu-ts';
import { readWalletJournal, writeWalletJournal, type WalletJournal } from './payment-journal.js';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const CHUNK_KEY = 'satstreamr_wallet_chunks';

type ChunkPlan = { amount: number; groups: string[][] };

// ---------------------------------------------------------------------------
// Internal listener registry
// ---------------------------------------------------------------------------

const balanceListeners: Set<(balance: number) => void> = new Set();

function notifyListeners(): void {
  const balance = getBalance();
  for (const cb of balanceListeners) {
    try { cb(balance); }
    catch { console.error('[wallet] balance observer failed after committed wallet update'); }
  }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/** Reads all stored proofs from localStorage. */
export function getProofs(): Proof[] {
  return readWalletJournal().proofs;
}

/** Replaces the stored proofs with the provided array. */
export function setProofs(proofs: Proof[]): void {
  updateWallet(journal => { journal.proofs = proofs; });
}

export function updateWallet(change: (journal: WalletJournal) => void): void {
  const journal = readWalletJournal();
  change(journal);
  writeWalletJournal(journal);
  notifyListeners();
}

/** Appends the provided proofs to the existing stored proofs. */
export function addProofs(proofs: Proof[]): void {
  const existing = getProofs();
  setProofs([...existing, ...proofs]);
}

/**
 * Selects proofs totaling >= the requested amount.
 *
 * Strategy: sort proofs ascending by amount and greedily select until the
 * running sum meets or exceeds `amount`. Does not mutate the store.
 *
 * Throws if the wallet does not hold enough proofs to cover `amount`.
 */
export function selectProofs(amount: number): Proof[] {
  const all = getProofs();

  // Sort ascending so we use smaller denominations first.
  const sorted = [...all].sort((a, b) => a.amount - b.amount);

  const selected: Proof[] = [];
  let total = 0;

  for (const proof of sorted) {
    if (total >= amount) break;
    selected.push(proof);
    total += proof.amount;
  }

  if (total < amount) {
    throw new Error(
      `Insufficient wallet balance: need ${amount} sats, have ${total} sats`
    );
  }

  return selected;
}

export function spendProofs(amount: number): Proof[] {
  const selected = selectProofs(amount);
  const all = getProofs();
  const selectedSecrets = new Set(selected.map((p) => p.secret));
  const remaining = all.filter((p) => !selectedSecrets.has(p.secret));
  setProofs(remaining);

  return selected;
}

/** Removes proofs by secret, preserving the requested order. */
export function removeProofs(secrets: string[]): Proof[] {
  const wanted = new Set(secrets);
  const all = getProofs();
  const bySecret = new Map(all.map((proof) => [proof.secret, proof]));
  const selected = secrets.map((secret) => bySecret.get(secret));
  if (selected.some((proof) => proof === undefined) || selected.length !== wanted.size) {
    throw new Error('Prepared proofs are missing from the wallet');
  }
  setProofs(all.filter((proof) => !wanted.has(proof.secret)));
  return selected as Proof[];
}

function readChunkPlan(): ChunkPlan | null {
  const raw = localStorage.getItem(CHUNK_KEY);
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw) as ChunkPlan;
    if (typeof parsed.amount !== 'number' || !Array.isArray(parsed.groups)) return null;
    return parsed;
  } catch {
    return null;
  }
}

/** Drops groups whose proofs are no longer all in the wallet. */
export function getChunkPlan(): { amount: number; groups: Proof[][] } {
  const plan = readChunkPlan();
  if (plan === null) return { amount: 0, groups: [] };
  const bySecret = new Map(getProofs().map((proof) => [proof.secret, proof]));
  const groups: Proof[][] = [];
  let dropped = false;
  for (const secrets of plan.groups) {
    const proofs = secrets.map((secret) => bySecret.get(secret));
    if (proofs.every((proof) => proof !== undefined)) groups.push(proofs as Proof[]);
    else dropped = true;
  }
  if (dropped) setChunkPlan(plan.amount, groups);
  return groups.length === 0 ? { amount: 0, groups: [] } : { amount: plan.amount, groups };
}

/** Remembers which proofs form each prepared payment. Does not move proofs. */
export function setChunkPlan(amount: number, groups: Proof[][]): void {
  requireWalletOwner();
  if (groups.length === 0) {
    localStorage.removeItem(CHUNK_KEY);
    return;
  }
  const plan: ChunkPlan = {
    amount,
    groups: groups.map((group) => group.map((proof) => proof.secret)),
  };
  localStorage.setItem(CHUNK_KEY, JSON.stringify(plan));
}

export function clearChunkPlan(): void {
  requireWalletOwner();
  localStorage.removeItem(CHUNK_KEY);
}

/** Removes one prepared group for `amount` and returns its proofs. */
export function takeChunk(amount: number): Proof[] {
  const plan = getChunkPlan();
  const next = plan.amount === amount ? plan.groups[0] : undefined;
  if (next === undefined) {
    throw new Error(`No prepared payment of ${amount} sats`);
  }
  const total = next.reduce((sum, proof) => sum + proof.amount, 0);
  if (total !== amount) {
    throw new Error(`Prepared payment summed to ${total} sats, expected ${amount}`);
  }
  const proofs = removeProofs(next.map((proof) => proof.secret));
  setChunkPlan(amount, plan.groups.slice(1));
  return proofs;
}

/** Returns the sum of all stored proof amounts. */
export function getBalance(): number {
  return getProofs().reduce((sum, p) => sum + p.amount, 0);
}

/**
 * Subscribes to balance changes.
 *
 * The callback is invoked after any mutation (setProofs, addProofs, spendProofs)
 * with the new balance.
 *
 * @returns An unsubscribe function.
 */
export function onBalanceChange(cb: (balance: number) => void): () => void {
  balanceListeners.add(cb);
  return () => {
    balanceListeners.delete(cb);
  };
}
