/**
 * cashu-wallet.ts
 *
 * Browser-targeted Cashu wallet module for satstreamr.
 *
 * Wraps @cashu/cashu-ts to provide the Cashu operations needed by the
 * payment flow:
 *   - preSplitProofs  — NUT-03 swap that pre-splits proofs into exact-denomination chunks
 *
 * The mint URL is resolved via getMintUrl() from lib/config.ts: it prefers
 * VITE_MINT_URL when set, otherwise uses the Vite proxy path /mint so the
 * app works on both localhost and LAN without manual configuration.
 *
 * ARCHITECTURE NOTE: Lightning is used only for deposit (fund wallet) and
 * withdraw (cash out). Streaming micropayments use Cashu swaps — fast,
 * reliable, ~50-200ms, no Lightning round-trip in the payment loop.
 */

import { CashuMint, CashuWallet } from '@cashu/cashu-ts';
import type { Proof, MintKeys } from '../types/cashu.js';
import { InsufficientFundsError } from '../payments/ports.js';
import { getMintUrl } from './config.js';
import { getChunkPlan, getProofs, setChunkPlan } from './wallet-store.js';
import { readWalletJournal, type WithdrawalQuote } from './payment-journal.js';
import { reservePreparation, settlePreparation } from './wallet-preparation.js';
import { requireWalletOwner } from './wallet-ownership.js';
import { mintRequest } from './mint-outputs.js';

export const WITHDRAWAL_PENDING = 'Withdrawal pending. Do not pay again. Check the withdrawal in the app.';

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export class DLEQVerificationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DLEQVerificationError';
  }
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/** Builds a connected, key-loaded CashuWallet for the sat unit. */
export async function buildWallet(): Promise<{
  wallet: CashuWallet;
  mintKeys: MintKeys;
  feePpk: number;
}> {
  const mint = new CashuMint(getMintUrl());
  const wallet = new CashuWallet(mint, { unit: 'sat' });
  await wallet.loadMint();

  const activeKeyset = wallet.keysets.find((ks) => ks.active && ks.unit === 'sat');
  if (!activeKeyset) {
    throw new Error('No active sat keyset found on mint');
  }

  const mintKeys = await wallet.getKeys(activeKeyset.id);
  const feePpk = activeKeyset.input_fee_ppk ?? 0;

  return { wallet, mintKeys, feePpk };
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/** Nutshell rejects swap arrays longer than 1000. Stay under that for inputs and outputs. */
export const SWAP_PROOF_LIMIT = 900;

export function proofSum(proofs: Proof[]): number {
  return proofs.reduce((sum, proof) => sum + proof.amount, 0);
}

/** Largest-first split into amounts the active keyset can sign. */
export function decomposeAmount(amount: number, denominations: number[]): number[] {
  const denoms = [...denominations].filter((denom) => denom > 0).sort((a, b) => b - a);
  const parts: number[] = [];
  let rest = amount;
  for (const denom of denoms) {
    while (rest >= denom) {
      parts.push(denom);
      rest -= denom;
    }
  }
  if (rest !== 0) {
    throw new Error(`Cannot split ${amount} sats with the mint keyset`);
  }
  return parts;
}

export async function recoverPreparation(): Promise<void> {
  const pending = readWalletJournal().preparation;
  if (!pending) return;
  const { wallet } = await mintRequest(buildWallet());
  await settlePreparation(wallet, pending, true);
}

interface PreparationBatch {
  inputs: Proof[];
  chunks: number;
  fee: number;
}

function pickBatch(
  loose: Proof[],
  chunkSats: number,
  maxChunks: number,
  remaining: number,
  feeOf: (proofs: Proof[]) => number,
): PreparationBatch | null {
  const sorted = [...loose].sort((a, b) => b.amount - a.amount).slice(0, SWAP_PROOF_LIMIT);
  const inputs: Proof[] = [];
  let best: PreparationBatch | null = null;
  let total = 0;
  for (const proof of sorted) {
    inputs.push(proof);
    total += proof.amount;
    const fee = feeOf(inputs);
    const limit = Math.min(maxChunks, Math.floor((remaining - fee) / chunkSats));
    // Adding inputs cannot lower the fee or raise this budget ceiling.
    if (limit <= (best?.chunks ?? 0)) break;
    const chunks = Math.min(limit, Math.floor((total - fee) / chunkSats));
    if (chunks <= (best?.chunks ?? 0)) continue;
    best = { inputs: [...inputs], chunks, fee };
    if (chunks === limit) break;
  }
  return best;
}

/**
 * Prepares synchronous per-tick payments for `chunkSats`.
 *
 * Each payment is a group of keyset amounts that sums to the rate (5 is 4+1).
 * The swap asks only for complete groups. Leftover sats come back as change
 * and stay loose in the wallet. A later tick sends one whole group.
 *
 * @param chunkSats    The amount each payment must sum to.
 * @param totalBudget  Cap on ready groups plus new swap fees. Defaults to the balance after recovery.
 * @returns The number of payments ready.
 */
export async function preSplitProofs(
  chunkSats: number,
  totalBudget?: number
): Promise<number> {
  if (!Number.isSafeInteger(chunkSats) || chunkSats <= 0 ||
    (totalBudget !== undefined && (!Number.isSafeInteger(totalBudget) || totalBudget < 0))) {
    throw new Error('Invalid preparation amount or budget');
  }
  await recoverPreparation();
  const { wallet, mintKeys } = await mintRequest(buildWallet());
  const available = getProofs();
  const balance = proofSum(available);
  const budget = totalBudget === undefined ? balance : Math.min(totalBudget, balance);
  const capacity = Math.floor(budget / chunkSats);
  const stored = getChunkPlan();
  let groups = stored.amount === chunkSats ? stored.groups.slice(0, capacity) : [];
  if (stored.groups.length !== groups.length) setChunkPlan(chunkSats, groups);
  if (!capacity) throw new InsufficientFundsError(`Insufficient balance: ${budget} sats available, need at least ${chunkSats} sats`);
  if (groups.length === capacity) return groups.length;

  const denominations = Object.keys(mintKeys.keys).map(Number);
  const parts = decomposeAmount(chunkSats, denominations);

  const reserved = new Set(groups.flat().map((proof) => proof.secret));
  let loose = available.filter((proof) => !reserved.has(proof.secret));

  // A power-of-two rate is already one proof. Keep those and swap only the rest.
  if (parts.length === 1) {
    const ready: Proof[][] = [];
    const rest: Proof[] = [];
    for (const proof of loose) {
      if (proof.amount === chunkSats && groups.length + ready.length < capacity) ready.push([proof]);
      else rest.push(proof);
    }
    if (ready.length > 0) {
      groups = [...groups, ...ready];
      loose = rest;
      setChunkPlan(chunkSats, groups);
    }
  }

  const maxChunks = Math.max(1, Math.floor(SWAP_PROOF_LIMIT / parts.length));
  let remaining = budget - groups.length * chunkSats;
  while (remaining >= chunkSats && loose.length > 0) {
    const batch = pickBatch(loose, chunkSats, maxChunks, remaining, proofs => wallet.getFeesForProofs(proofs));
    if (batch === null) break;

    const spent = new Set(batch.inputs.map((proof) => proof.secret));
    loose = loose.filter((proof) => !spent.has(proof.secret));
    const sendAmounts = Array.from({ length: batch.chunks }, () => parts).flat();
    const cost = batch.chunks * chunkSats + batch.fee;
    const change = proofSum(batch.inputs) - cost;
    const amounts = [...sendAmounts, ...decomposeAmount(change, denominations)];
    const pending = reservePreparation(batch.inputs, amounts, mintKeys, chunkSats, parts.length, batch.chunks);
    const kept = await settlePreparation(wallet, pending, false);
    remaining -= cost;
    groups = getChunkPlan().groups;
    loose = [...loose, ...kept];
  }

  if (groups.length === 0) {
    throw new InsufficientFundsError(`Insufficient balance after fees: ${budget} sats available, need at least ${chunkSats} sats plus fees`);
  }
  return groups.length;
}

// ---------------------------------------------------------------------------
// Melt (cash-out) — NUT-05
// ---------------------------------------------------------------------------

/**
 * Fetches a melt quote from the mint for a BOLT11 invoice.
 *
 * @param invoice  BOLT11 Lightning invoice string.
 * @returns Quote object containing `quote` ID, `amount`, and `fee_reserve`.
 */
export async function getMeltQuote(
  invoice: string,
  proofs?: Proof[]
): Promise<WithdrawalQuote> {
  if (readWalletJournal().withdrawal) throw new Error(WITHDRAWAL_PENDING);
  const mint = getMintUrl();
  const { wallet } = await mintRequest(buildWallet());
  requireWalletOwner();
  const meltQuote = await mintRequest(wallet.createMeltQuote(invoice));
  if (!meltQuote.quote || meltQuote.state !== 'UNPAID' || meltQuote.unit !== 'sat' || meltQuote.request !== invoice
    || !Number.isSafeInteger(meltQuote.amount) || meltQuote.amount <= 0
    || !Number.isSafeInteger(meltQuote.fee_reserve) || meltQuote.fee_reserve < 0
    || !Number.isSafeInteger(meltQuote.expiry) || meltQuote.expiry < 0) throw new Error('Invalid withdrawal quote');
  const feeProofs = proofs ?? getProofs();
  const inputFee = wallet.getFeesForProofs(feeProofs);
  return {
    mint, expiry: meltQuote.expiry,
    quote: meltQuote.quote,
    amount: meltQuote.amount,
    fee_reserve: meltQuote.fee_reserve,
    inputFee,
  };
}

// ---------------------------------------------------------------------------
// Withdraw estimation
// ---------------------------------------------------------------------------

/** How large an invoice can be once the melt fee and a lightning reserve are set aside. */
export function meltSpendLimit(balance: number, inputFee: number): {
  balance: number;
  inputFee: number;
  lightningBuffer: number;
  maxAmount: number;
} {
  const lightningBuffer = Math.max(2, Math.ceil(balance * 0.01));
  return { balance, inputFee, lightningBuffer, maxAmount: Math.max(0, balance - inputFee - lightningBuffer) };
}

export async function estimateMaxWithdrawable(): Promise<{
  maxAmount: number;
  inputFee: number;
  lightningBuffer: number;
  balance: number;
}> {
  const { wallet } = await buildWallet();
  const proofs = getProofs();
  const balance = proofs.reduce((s, p) => s + p.amount, 0);
  return meltSpendLimit(balance, wallet.getFeesForProofs(proofs));
}
