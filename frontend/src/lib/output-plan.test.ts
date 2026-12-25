import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { OutputData } from '@cashu/cashu-ts';
import { allocatePlan, withVerificationSeed } from './output-plan.js';
import { readWalletJournal } from './payment-journal.js';
import { updateWallet } from './wallet-store.js';

const mint = 'http://127.0.0.1:13338';
vi.mock('./config.js', () => ({ getMintUrl: () => mint }));
vi.mock('./wallet-ownership.js', () => ({ requireWalletOwner: vi.fn() }));
const v1 = '009a1f293253e41e';
const v2 = '01' + 'ab'.repeat(32);
const seed = crypto.getRandomValues(new Uint8Array(64));
let storage: Map<string, string>;
beforeEach(() => {
  storage = new Map();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  });
});
afterEach(() => vi.unstubAllGlobals());

function reserve(id: string, ordered = [2]) {
  return updateWallet(journal => {
    const plan = allocatePlan(journal, { id, unit: 'sat', keys: { 1: 'pub', 2: 'pub' } }, { ordered });
    journal.deposits ??= [];
    journal.deposits.push({ mint, quote: crypto.randomUUID(), amount: ordered.reduce((s, n) => s + n), plan });
    return plan.outputs.map(o => o.message.B_);
  });
}

it('keeps ordered outputs and advances each keyset independently across unlocks', async () => {
  await withVerificationSeed(seed, 'create', async () => {
    const first = reserve(v1, [2, 1, 2]);
    expect(new Set(first).size).toBe(3);
    reserve(v2);
    expect(readWalletJournal().derivation?.next).toEqual({ [v1]: 3, [v2]: 1 });
    expect(readWalletJournal().deposits?.[0]?.plan?.outputs.map(o => o.message.amount)).toEqual([2, 1, 2]);
  });
  expect(() => reserve(v1)).toThrow('locked');
  await withVerificationSeed(seed, 'resume', async () => {
    expect(reserve(v1)[0] === OutputData.createSingleDeterministicData(2, seed, 3, v1).blindedMessage.B_).toBe(true);
    expect(readWalletJournal().derivation?.next).toEqual({ [v1]: 4, [v2]: 1 });
  });
});

it('never commits counters separately from the recovery plan when storage fails', async () => {
  await withVerificationSeed(seed, 'create', async () => {
    vi.spyOn(localStorage, 'setItem').mockImplementationOnce(() => { throw new Error('quota'); });
    expect(() => reserve(v1)).toThrow('quota');
    expect(readWalletJournal().derivation?.next).toEqual({});
    expect(readWalletJournal().deposits).toBeUndefined();
    reserve(v1);
    expect(readWalletJournal().derivation?.next[v1]).toBe(1);
  });
});

it('refuses missing state, wrong seeds, re-enrollment and unsupported keysets', async () => {
  const noop = async () => {};
  await expect(withVerificationSeed(seed, 'resume', noop)).rejects.toThrow('identity');
  await withVerificationSeed(seed, 'create', async () => {
    expect(() => reserve('02' + 'ab'.repeat(32))).toThrow('Unsupported');
    expect(readWalletJournal().derivation?.next).toEqual({});
  });
  await expect(withVerificationSeed(new Uint8Array(64), 'resume', noop)).rejects.toThrow('identity');
  await expect(withVerificationSeed(seed, 'create', noop)).rejects.toThrow('fresh');
});

it('fails closed on a corrupt counter rather than restarting from zero', async () => {
  await withVerificationSeed(seed, 'create', async () => { reserve(v1); });
  const record = readWalletJournal();
  expect(record.version).toBe(2);
  for (const invalid of [{ ...record, derivation: undefined }, { ...record, version: 1 },
    { ...record, derivation: { ...record.derivation, next: { [v1]: -1 } } }]) {
    storage.set('satstreamr_wallet_proofs', JSON.stringify(invalid));
    expect(readWalletJournal).toThrow('Invalid wallet journal');
  }
});
