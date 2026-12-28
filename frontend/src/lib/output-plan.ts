import { OutputData, type MintKeys } from '@cashu/cashu-ts';
import { getMintUrl } from './config.js';
import { saveOutputs } from './mint-outputs.js';
import { initializeDerivation, readWalletJournal, supportedKeyset, type ClaimPlan, type WalletJournal } from './payment-journal.js';
import { requireWalletOwner } from './wallet-ownership.js';

type Request = { amount: number } | { ordered: number[] } | { blanks: number };
let unlocked: { seed: Uint8Array; id: string } | undefined;

export async function seedFingerprint(seed: Uint8Array): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new Uint8Array(seed));
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
}

// Verification harness only. Never enroll an existing wallet or infer first use on reload.
export async function withVerificationSeed<T>(seed: Uint8Array, mode: 'create' | 'resume', run: () => Promise<T>): Promise<T> {
  const mint = getMintUrl();
  if (!import.meta.env.DEV || mint !== 'http://127.0.0.1:13338' || seed.length !== 64) throw new Error('Verification only');
  const id = await seedFingerprint(seed);
  requireWalletOwner();
  if (unlocked) throw new Error('Wallet already unlocked');
  if (mode === 'create') initializeDerivation({ mint, seedId: id, next: {} });
  const state = readWalletJournal().derivation;
  if (state?.mint !== mint || state.seedId !== id) throw new Error('Wallet identity mismatch');
  unlocked = { seed, id };
  try { return await run(); }
  finally { unlocked = undefined; }
}

// Call only inside the journal mutation that saves the resulting recovery plan.
export function allocatePlan(journal: WalletJournal, keys: MintKeys, request: Request): ClaimPlan {
  const state = journal.derivation;
  if (!state && !unlocked) {
    if ('ordered' in request) return saveOutputs(keys, request.ordered.map(n => OutputData.createSingleRandomData(n, keys.id)));
    if ('blanks' in request) return saveOutputs(keys, OutputData.createRandomData(0, keys, Array(request.blanks).fill(0)));
    return saveOutputs(keys, OutputData.createRandomData(request.amount, keys));
  }
  if (!import.meta.env.DEV || !state || !unlocked || state.seedId !== unlocked.id || state.mint !== getMintUrl()) {
    throw new Error('Deterministic wallet locked');
  }
  if (!supportedKeyset(keys.id) || keys.unit !== 'sat') throw new Error('Unsupported deterministic keyset');
  const start = state.next[keys.id] ?? 0;
  const { seed } = unlocked;
  const outputs = 'ordered' in request
    ? request.ordered.map((amount, i) => OutputData.createSingleDeterministicData(amount, seed, start + i, keys.id))
    : 'blanks' in request
      ? OutputData.createDeterministicData(0, seed, start, keys, Array(request.blanks).fill(0))
      : OutputData.createDeterministicData(request.amount, seed, start, keys);
  const next = start + outputs.length;
  if (!outputs.length || next > 2 ** 31) throw new Error('Invalid deterministic counter range');
  state.next[keys.id] = next;
  return saveOutputs(keys, outputs);
}
