import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { OutputData } from '@cashu/cashu-ts';
import { generateMnemonic, mnemonicToSeedSync } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { allocatePlan } from './output-plan.js';
import { readWalletJournal } from './payment-journal.js';
import { updateWallet } from './wallet-store.js';

const mint = 'http://127.0.0.1:13338';
vi.mock('./wallet-ownership.js', () => ({ requireWalletOwner: vi.fn() }));
const v1 = '009a1f293253e41e';
const v2 = '01' + 'ab'.repeat(32);
const words = generateMnemonic(wordlist, 128);
const seed = mnemonicToSeedSync(words);
const key = 'satstreamr_wallet_proofs';
const fresh = { version: 2, proofs: [], receipts: {}, outgoing: {}, derivation: { mint, words, next: {} } };
let storage: Map<string, string>;
beforeEach(() => {
  vi.stubEnv('VITE_MINT_URL', mint);
  storage = new Map([[key, JSON.stringify(fresh)]]);
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  });
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

function reserve(id: string, ordered = [2]) {
  return updateWallet(journal => {
    const plan = allocatePlan(journal, { id, unit: 'sat', keys: { 1: 'pub', 2: 'pub' } }, { ordered });
    journal.deposits ??= [];
    journal.deposits.push({ mint, quote: crypto.randomUUID(), amount: ordered.reduce((s, n) => s + n), plan });
    return plan.outputs.map(o => o.message.B_);
  });
}

it('derives ordered outputs from the saved words and advances each keyset independently', () => {
  expect(new Set(reserve(v1, [2, 1, 2])).size).toBe(3);
  reserve(v2);
  expect(readWalletJournal().deposits?.[0]?.plan?.outputs.map(o => o.message.amount)).toEqual([2, 1, 2]);
  expect(reserve(v1)[0] === OutputData.createSingleDeterministicData(2, seed, 3, v1).blindedMessage.B_).toBe(true);
  expect(readWalletJournal().derivation?.next).toEqual({ [v1]: 4, [v2]: 1 });
});

it('never commits counters separately from the recovery plan when storage fails', () => {
  vi.spyOn(localStorage, 'setItem').mockImplementationOnce(() => { throw new Error('quota'); });
  expect(() => reserve(v1)).toThrow('quota');
  expect(readWalletJournal()).toEqual(fresh);
  reserve(v1);
  expect(readWalletJournal().derivation?.next[v1]).toBe(1);
});

it('refuses unsupported keysets and other mints without moving counters', () => {
  expect(() => reserve('02' + 'ab'.repeat(32))).toThrow('Unsupported');
  vi.stubEnv('VITE_MINT_URL', 'https://other.test');
  expect(() => reserve(v1)).toThrow('another mint');
  expect(readWalletJournal()).toEqual(fresh);
});

it('fails closed on corrupt recovery data rather than restarting from zero', () => {
  for (const invalid of [{ ...fresh, derivation: undefined }, { ...fresh, version: 1 },
    { ...fresh, derivation: { ...fresh.derivation, words: 'too short' } },
    { ...fresh, derivation: { ...fresh.derivation, next: { [v1]: -1 } } }]) {
    storage.set(key, JSON.stringify(invalid));
    expect(readWalletJournal).toThrow('Invalid wallet journal');
  }
});
