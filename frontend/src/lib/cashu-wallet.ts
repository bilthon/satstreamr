/**
 * cashu-wallet.ts
 *
 * Browser-targeted Cashu wallet module for satstreamr.
 *
 * Wraps @cashu/cashu-ts to provide the Cashu operations needed by the
 * payment flow:
 *   - preSplitProofs  — NUT-03 swap that pre-splits proofs into exact-denomination chunks
 *   - claimProofs     — NUT-03 plain swap to claim received proofs (tutor side)
 *   - checkTokenState — NUT-07 proof state query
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
import { getMintUrl } from './config.js';
import { addProofs, clearChunkPlan, getChunkPlan, getProofs, removeProofs, setChunkPlan } from './wallet-store.js';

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
const SWAP_PROOF_LIMIT = 900;

function proofSum(proofs: Proof[]): number {
  return proofs.reduce((sum, proof) => sum + proof.amount, 0);
}

/** Largest-first split into amounts the active keyset can sign. */
function decomposeAmount(amount: number, denominations: number[]): number[] {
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

/**
 * Walks `send` in order. A full slice that sums to the rate is one payment.
 * A short tail is change, not a failed payment.
 */
function sliceGroups(send: Proof[], parts: number[], chunkSats: number): { ready: Proof[][]; change: Proof[] } {
  const ready: Proof[][] = [];
  const change: Proof[] = [];
  for (let index = 0; index < send.length; index += parts.length) {
    const slice = send.slice(index, index + parts.length);
    if (slice.length < parts.length) {
      change.push(...slice);
      break;
    }
    const total = proofSum(slice);
    if (total !== chunkSats) {
      throw new Error(`Payment group summed to ${total} sats, expected ${chunkSats}`);
    }
    ready.push(slice);
  }
  return { ready, change };
}

function pickBatch(
  loose: Proof[],
  chunkSats: number,
  maxChunks: number,
  feeOf: (proofs: Proof[]) => number,
): { inputs: Proof[]; chunks: number } | null {
  const sorted = [...loose].sort((a, b) => b.amount - a.amount).slice(0, SWAP_PROOF_LIMIT);
  const inputs: Proof[] = [];
  let best: { inputs: Proof[]; chunks: number } | null = null;
  for (const proof of sorted) {
    inputs.push(proof);
    const chunks = Math.min(maxChunks, Math.floor((proofSum(inputs) - feeOf(inputs)) / chunkSats));
    if (chunks < 1) continue;
    if (best !== null && chunks <= best.chunks) break;
    best = { inputs: [...inputs], chunks };
    if (chunks >= maxChunks) break;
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
 * @param totalBudget  The wallet balance available for the session.
 * @returns The number of payments ready.
 */
export async function preSplitProofs(
  chunkSats: number,
  totalBudget: number
): Promise<number> {
  const { wallet, mintKeys } = await buildWallet();
  const available = getProofs();
  const stored = getChunkPlan();
  let groups = stored.amount === chunkSats ? stored.groups : [];
  if (stored.groups.length > 0 && stored.amount !== chunkSats) clearChunkPlan();

  // Fee was already paid for proofs sitting in a group. Only an empty plan
  // has to clear the fee before the first swap.
  if (groups.length === 0) {
    const probeFee = wallet.getFeesForProofs(available);
    if (totalBudget - probeFee < chunkSats) {
      throw new Error(
        `Insufficient balance after fees: ${totalBudget} sats available, ` +
        `${probeFee} sat fee, need at least ${chunkSats} sats`
      );
    }
  }

  const denominations = Object.keys(mintKeys.keys).map(Number);
  const parts = decomposeAmount(chunkSats, denominations);

  const reserved = new Set(groups.flat().map((proof) => proof.secret));
  let loose = available.filter((proof) => !reserved.has(proof.secret));

  // A power-of-two rate is already one proof. Keep those and swap only the rest.
  if (parts.length === 1) {
    const ready: Proof[][] = [];
    const rest: Proof[] = [];
    for (const proof of loose) {
      if (proof.amount === chunkSats) ready.push([proof]);
      else rest.push(proof);
    }
    if (ready.length > 0) {
      groups = [...groups, ...ready];
      loose = rest;
      setChunkPlan(chunkSats, groups);
    }
  }

  const maxChunks = Math.max(1, Math.floor(SWAP_PROOF_LIMIT / parts.length));
  while (loose.length > 0) {
    const batch = pickBatch(loose, chunkSats, maxChunks, (proofs) => wallet.getFeesForProofs(proofs));
    if (batch === null) break;

    const spent = new Set(batch.inputs.map((proof) => proof.secret));
    loose = loose.filter((proof) => !spent.has(proof.secret));
    const inputs = removeProofs(batch.inputs.map((proof) => proof.secret));
    const sendAmounts = Array.from({ length: batch.chunks }, () => parts).flat();

    let result: { send: Proof[]; keep: Proof[] };
    try {
      result = await wallet.swap(batch.chunks * chunkSats, inputs, {
        outputAmounts: { sendAmounts },
      });
    } catch (err) {
      addProofs(inputs);
      throw err;
    }

    let ready: Proof[][];
    let change: Proof[];
    try {
      ({ ready, change } = sliceGroups(result.send, parts, chunkSats));
    } catch (err) {
      addProofs([...result.send, ...result.keep]);
      throw err;
    }

    const kept = [...change, ...result.keep];
    if (ready.length > 0) addProofs(ready.flat());
    if (kept.length > 0) addProofs(kept);
    groups = [...groups, ...ready];
    setChunkPlan(chunkSats, groups);
    loose = [...loose, ...kept];
    if (ready.length === 0) break;
  }

  if (groups.length === 0) {
    const fee = wallet.getFeesForProofs(getProofs());
    throw new Error(
      `Insufficient balance after fees: ${totalBudget} sats available, ` +
      `${fee} sat fee, need at least ${chunkSats} sats`
    );
  }
  return groups.length;
}

/**
 * Claims plain unlocked Cashu proofs by performing a NUT-03 swap.
 *
 * No private key or P2PK signature required — the proofs are plain unlocked
 * tokens. The tutor calls this to convert received proofs into fresh ones.
 * The swap fee is borne by the tutor (deducted from `receiveAmount`).
 *
 * @param proofs  Plain unlocked proofs received from the viewer.
 * @returns `{ success: true, newProofs }` on successful claim.
 */
export async function claimProofs(
  proofs: Proof[]
): Promise<{ success: boolean; newProofs: Proof[] }> {
  const { wallet } = await buildWallet();

  const totalAmount = proofs.reduce((s, p) => s + p.amount, 0);
  const fee = wallet.getFeesForProofs(proofs);
  const receiveAmount = totalAmount - fee;

  if (receiveAmount <= 0) {
    throw new Error(
      `Proof total (${totalAmount}) cannot cover swap fee (${fee})`
    );
  }

  // Plain swap — no privkey, no P2PK.
  const swapResult = await wallet.swap(receiveAmount, proofs);

  const newProofs = [...swapResult.keep, ...swapResult.send];
  return { success: true, newProofs };
}

// ---------------------------------------------------------------------------
// Melt (cash-out) — NUT-05
// ---------------------------------------------------------------------------

/**
 * Fetches a melt quote from the mint for a BOLT11 invoice.
 *
 * Uses the cashu-ts wallet.createMeltQuote() which returns a full
 * MeltQuoteResponse needed by meltTokens().
 *
 * @param invoice  BOLT11 Lightning invoice string.
 * @returns Quote object containing `quote` ID, `amount`, and `fee_reserve`.
 */
export async function getMeltQuote(
  invoice: string,
  proofs?: Proof[]
): Promise<{ quote: string; amount: number; fee_reserve: number; inputFee: number }> {
  const { wallet } = await buildWallet();
  const meltQuote = await wallet.createMeltQuote(invoice);
  const feeProofs = proofs ?? getProofs();
  const inputFee = wallet.getFeesForProofs(feeProofs);
  return {
    quote: meltQuote.quote,
    amount: meltQuote.amount,
    fee_reserve: meltQuote.fee_reserve,
    inputFee,
  };
}

/**
 * Melts Cashu proofs to pay a BOLT11 Lightning invoice (NUT-05).
 *
 * Uses wallet.meltProofs() which sends NUT-08 blank outputs so the mint
 * can return change for any unused fee reserve.
 *
 * @param invoice   BOLT11 invoice to pay (used to re-create the melt quote).
 * @param _quoteId  Unused — kept for API compatibility. The quote is re-fetched.
 * @param proofs    Proofs to use as inputs for the payment.
 * @returns `{ paid, payment_preimage, change }` on success.
 */
export async function meltTokens(
  invoice: string,
  _quoteId: string,
  proofs: Proof[]
): Promise<{ paid: boolean; payment_preimage: string | null; change: Proof[] }> {
  const { wallet } = await buildWallet();
  const meltQuote = await wallet.createMeltQuote(invoice);
  const result = await wallet.meltProofs(meltQuote, proofs);

  const paid = result.quote.state === 'PAID';
  const preimage = (result.quote as Record<string, unknown>)['payment_preimage'] as string | null ?? null;

  return { paid, payment_preimage: preimage, change: result.change };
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

/**
 * Checks the spend state of a set of Cashu proofs (NUT-07).
 *
 * All proofs in a single payment chunk share the same state (they were minted
 * together and are redeemed together), so this returns the state of the first
 * proof as a convenience.
 *
 * @param proofs  The proofs to check.
 * @returns `"unspent"`, `"spent"`, or `"pending"`.
 */
export async function checkTokenState(
  proofs: Proof[]
): Promise<'unspent' | 'spent' | 'pending'> {
  const { wallet } = await buildWallet();
  const states = await wallet.checkProofsStates(proofs);

  if (states.length === 0) {
    throw new Error('checkProofsStates returned an empty response');
  }

  const firstState = states[0]!.state;

  switch (firstState) {
    case 'UNSPENT':
      return 'unspent';
    case 'SPENT':
      return 'spent';
    case 'PENDING':
      return 'pending';
    default:
      throw new Error(`Unknown proof state: ${String(firstState)}`);
  }
}
