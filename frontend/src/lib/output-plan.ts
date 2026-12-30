import { OutputData, type MintKeys } from '@cashu/cashu-ts';
import { mnemonicToSeedSync } from '@scure/bip39';
import { getMintUrl } from './config.js';
import { saveOutputs } from './mint-outputs.js';
import { supportedKeyset, type ClaimPlan, type WalletJournal } from './payment-journal.js';

type Request = { amount: number } | { ordered: number[] } | { blanks: number };
let cached: { words: string; seed: Uint8Array } | undefined;

// Key stretching is slow, so derive once per page.
function seedOf(words: string): Uint8Array {
  if (cached?.words !== words) cached = { words, seed: mnemonicToSeedSync(words) };
  return cached.seed;
}

// Call only inside the journal mutation that saves the resulting recovery plan.
export function allocatePlan(journal: WalletJournal, keys: MintKeys, request: Request): ClaimPlan {
  const state = journal.derivation;
  if (!state) {
    if ('ordered' in request) return saveOutputs(keys, request.ordered.map(n => OutputData.createSingleRandomData(n, keys.id)));
    if ('blanks' in request) return saveOutputs(keys, OutputData.createRandomData(0, keys, Array(request.blanks).fill(0)));
    return saveOutputs(keys, OutputData.createRandomData(request.amount, keys));
  }
  if (state.mint !== getMintUrl()) throw new Error('Wallet belongs to another mint');
  if (!supportedKeyset(keys.id) || keys.unit !== 'sat') throw new Error('Unsupported deterministic keyset');
  const start = state.next[keys.id] ?? 0;
  const seed = seedOf(state.words);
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
