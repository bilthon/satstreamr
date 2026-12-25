import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { readWalletJournal, type WalletJournal } from './payment-journal.js';
import { reconcileProofs } from './proof-reconciliation.js';

const scan = vi.hoisted(() => vi.fn());
vi.mock('./proof-discovery.js', () => ({ discoverProofs: scan }));
vi.mock('./wallet-ownership.js', () => ({ requireWalletOwner: vi.fn() }));
const mint = 'http://127.0.0.1:13338';
const id = '00aabbccddeeff00';
const seedId = 'ab'.repeat(32);
const findings = ['a', 'b'].map((secret, counter) => ({
  counter, blinded: `B${counter}`, state: 'UNSPENT', proof: { id, secret, amount: 1, C: `C${counter}` },
}));
const plan = {
  keys: { id, unit: 'sat', keys: { 1: 'key' } },
  outputs: findings.map(({ proof, blinded }) => ({
    secret: [proof.secret.charCodeAt(0)], factor: '1', message: { id, amount: 1, B_: blinded },
  })),
};
const deposit = { mint, quote: 'quote', amount: 2, plan };
const initial: WalletJournal = {
  version: 2, proofs: [], deposits: [deposit], receipts: {}, outgoing: {}, derivation: { mint, seedId, next: { [id]: 2 } },
};
const result = { mint, seedId, findings, start: 0, endExclusive: 1200 };
let stored: string;
const status = vi.fn();
beforeEach(() => {
  vi.stubEnv('VITE_MINT_URL', mint);
  stored = JSON.stringify(initial);
  vi.stubGlobal('localStorage', { getItem: () => stored, setItem: (_: string, value: string) => { stored = value; } });
  vi.stubGlobal('fetch', status.mockReset().mockImplementation(async () => Response.json({ state: 'ISSUED' })));
  scan.mockReset().mockResolvedValue(result);
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

it('commits a complete deposit exactly once even with overlapping scans, preserving counters', async () => {
  const attempts = await Promise.allSettled([reconcileProofs('test'), reconcileProofs('test')]);
  expect(attempts.filter(a => a.status === 'fulfilled')).toHaveLength(1);
  expect(readWalletJournal()).toMatchObject({ deposits: [], derivation: initial.derivation, proofs: findings.map(f => f.proof) });
  expect(await reconcileProofs('test')).toMatchObject({ credited: 0, existing: 2 });
  expect(readWalletJournal().proofs).toHaveLength(2);
});

it.each(['SPENT', 'PENDING', 'missing'])('keeps the whole deposit pending for a %s output', async state => {
  const partial = findings.slice(0, 1);
  if (state !== 'missing') partial.push({ ...findings[1]!, state });
  scan.mockResolvedValue({ ...result, findings: partial });
  expect(await reconcileProofs('test')).toMatchObject({ unverified: 1, credited: 0 });
  expect(status).not.toHaveBeenCalled();
  expect(readWalletJournal()).toEqual(initial);
});

it.each(['PAID', 'UNPAID', 'UNKNOWN'])('does not issue or credit a %s quote', async state => {
  status.mockResolvedValue(Response.json({ state }));
  expect(await reconcileProofs('test')).toMatchObject({ unverified: 2, credited: 0 });
  expect(readWalletJournal()).toEqual(initial);
});

it.each([
  { ...result, seedId: 'different' }, { ...result, mint: 'other' },
  { ...result, findings: [...findings, ...findings] },
  { ...result, findings: [{ ...findings[0], counter: 2 }] },
  { ...result, findings: [{ ...findings[0], proof: { ...findings[0]!.proof, secret: 'different' } }] },
])('rejects conflicting evidence %# without modifying the wallet', async invalid => {
  scan.mockResolvedValue(invalid);
  await expect(reconcileProofs('test')).rejects.toThrow('conflicts');
  expect(readWalletJournal()).toEqual(initial);
});

it('excludes reserved inputs and incoming receipt plans even when a deposit overlaps', async () => {
  stored = JSON.stringify({ ...initial,
    preparation: { mint, inputs: [findings[0]!.proof], plan, chunkSats: 1, groupSize: 1, chunks: 2 },
    receipts: { receipt: { kind: 'pending', token: 'token', plan } },
  });
  const before = stored;
  expect(await reconcileProofs('test')).toMatchObject({ held: 2, credited: 0 });
  expect(stored).toBe(before);
});

it('rejects duplicated plans and unreadable reservations without credit', async () => {
  for (const invalid of [
    { ...initial, deposits: [deposit, { ...deposit, quote: 'other' }] },
    { ...initial, outgoing: { session: { chunkId: 1, totalSatsPaid: 0, pending: { token: 'invalid', amount: 1 } } } },
  ]) {
    stored = JSON.stringify(invalid);
    await expect(reconcileProofs('test')).rejects.toThrow('conflicts');
    expect(stored).toBe(JSON.stringify(invalid));
  }
});

it('does not overwrite a payment that arrived during the scan', async () => {
  scan.mockImplementation(async () => {
    stored = JSON.stringify({ ...initial, receipts: { receipt: { kind: 'credited', token: 'token', amount: 1 } } });
    return result;
  });
  await expect(reconcileProofs('test')).rejects.toThrow('changed');
  expect(readWalletJournal().receipts.receipt?.kind).toBe('credited');
  expect(readWalletJournal().proofs).toHaveLength(0);
});

it('keeps the recovery plan after a failed write and allows retry', async () => {
  vi.spyOn(localStorage, 'setItem').mockImplementationOnce(() => { throw new Error('quota'); });
  await expect(reconcileProofs('test')).rejects.toThrow('quota');
  expect(readWalletJournal()).toEqual(initial);
  expect(await reconcileProofs('test')).toMatchObject({ credited: 2 });
});
