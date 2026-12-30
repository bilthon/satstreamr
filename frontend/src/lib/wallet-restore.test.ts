import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { generateMnemonic, validateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { readWalletJournal } from './payment-journal.js';
import { restoreWallet } from './wallet-restore.js';
import { confirmWordsSaved, ensureSeed, recoveryWords, uncoveredProofs } from './wallet-seed.js';

const scan = vi.hoisted(() => vi.fn());
vi.mock('./proof-discovery.js', () => ({ discoverProofs: scan }));
vi.mock('./wallet-ownership.js', () => ({ requireWalletOwner: vi.fn() }));
const mint = 'http://127.0.0.1:13338';
const words = generateMnemonic(wordlist, 128);
const key = 'satstreamr_wallet_proofs';
const [a, b] = ['00aaaaaaaaaaaaaa', '00bbbbbbbbbbbbbb'];
const found = (id: string, counter: number, amount: number, state: string) =>
  ({ counter, state, proof: { id, amount, secret: `${id}-${counter}`, C: 'point' } });
const legacy = { version: 1, proofs: [], receipts: {}, outgoing: {} };
let storage: Map<string, string>;
beforeEach(() => {
  vi.stubEnv('VITE_MINT_URL', mint);
  storage = new Map();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
  scan.mockReset().mockResolvedValue({ findings: [
    found(a, 7, 4, 'SPENT'), found(a, 2, 8, 'UNSPENT'), found(b, 0, 16, 'PENDING'), found(b, 1, 2, 'UNSPENT'),
  ] });
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

it('gives an empty wallet 12 valid words once and remembers that they were saved', () => {
  ensureSeed();
  const created = recoveryWords();
  expect(validateMnemonic(created, wordlist) && created.split(' ').length === 12).toBe(true);
  confirmWordsSaved();
  ensureSeed();
  expect(recoveryWords() === created).toBe(true);
  expect(readWalletJournal().derivation?.saved).toBe(true);
});

it('lists sats and unfinished operations that predate the words as uncovered', () => {
  const proof = (secret: string) => ({ id: a, amount: 1, secret, C: 'c' });
  const plan = (text: string) => ({ keys: { id: a, unit: 'sat', keys: { 1: 'k' } },
    outputs: [{ factor: '1', secret: [...new TextEncoder().encode(text)], message: { id: a, amount: 1, B_: text } }] });
  storage.set(key, JSON.stringify({ ...legacy, proofs: [proof('old')],
    preparation: { mint, inputs: [proof('input')], plan: plan('output'), chunkSats: 1, groupSize: 1, chunks: 1 },
    deposits: [{ mint, quote: 'q', amount: 1, plan: plan('deposit') }] }));
  ensureSeed();
  const journal = readWalletJournal();
  expect(new Set(journal.derivation?.uncovered)).toEqual(new Set(['old', 'input', 'output', 'deposit']));
  expect(journal.proofs).toEqual([proof('old')]);
  expect(uncoveredProofs({ ...journal, proofs: [...journal.proofs, proof('new')] })).toEqual([proof('old')]);
});

it('keeps every sat of a wallet saved as a plain proof list', () => {
  const proofs = [1, 4].map(amount => ({ id: a, amount, secret: `s${amount}`, C: 'c' }));
  storage.set(key, JSON.stringify(proofs));
  ensureSeed();
  expect(readWalletJournal()).toMatchObject({ version: 2, proofs, derivation: { uncovered: ['s1', 's4'] } });
});

it('adds words to a wallet that nearly fills browser storage', () => {
  const proofs = Array.from({ length: 200 }, (_, i) => ({ id: a, amount: 2, secret: `${i}`.padStart(12, '0') + 'f'.repeat(52), C: 'c'.repeat(66) }));
  const chunks = JSON.stringify({ amount: 2, groups: proofs.map(p => [p.secret]) });
  storage.set(key, JSON.stringify(proofs));
  storage.set('satstreamr_wallet_chunks', chunks);
  const limit = storage.get(key)!.length + chunks.length + 500;
  vi.spyOn(localStorage, 'setItem').mockImplementation((name, value) => {
    const others = [...storage].reduce((sum, [k, v]) => sum + (k === name ? 0 : v.length), 0);
    if (others + value.length > limit) throw new DOMException('full', 'QuotaExceededError');
    storage.set(name, value);
  });
  ensureSeed();
  const journal = readWalletJournal();
  expect(journal.proofs).toEqual(proofs);
  expect(uncoveredProofs(journal)).toHaveLength(200);
});

it('moves records saved under the old proxy URL to the mint itself', () => {
  const MINT_URL = 'https://mint.cubabitcoin.org';
  vi.stubEnv('VITE_MINT_URL', MINT_URL);
  storage.set(key, JSON.stringify({ ...legacy,
    deposits: [{ mint: 'https://satstreamr.com/mint', quote: 'q', amount: 8, plan: null }],
    receipts: { '["https://satstreamr.com/mint","abc123",0]': { kind: 'credited', token: 't', amount: 1 } } }));
  const journal = readWalletJournal();
  expect(journal.deposits?.[0]?.mint).toBe(MINT_URL);
  expect(Object.keys(journal.receipts)).toEqual([JSON.stringify([MINT_URL, 'abc123', 0])]);
});

it('credits only unspent proofs, resumes each keyset after its last signature and keeps unpaid invoices', async () => {
  const deposits = [{ mint, quote: 'q', amount: 8, plan: null }];
  storage.set(key, JSON.stringify({ ...legacy, deposits }));
  ensureSeed();
  expect(await restoreWallet({ words: `  ${words.toUpperCase().replaceAll(' ', '\n')} `, mint: `${mint}/` })).toEqual({ restored: 10, pending: 16 });
  const journal = readWalletJournal();
  expect(journal.proofs.map(p => p.amount)).toEqual([8, 2]);
  expect(journal.derivation).toEqual({ mint, words, saved: true, next: { [a]: 8, [b]: 2 } });
  expect(journal.deposits).toEqual(deposits);
  await expect(restoreWallet({ words, mint })).rejects.toThrow('still holds funds');
  expect(readWalletJournal()).toEqual(journal);
});

it.each([
  ['no activity', mint, () => scan.mockResolvedValue({ findings: [] })],
  ['an interrupted scan', mint, () => scan.mockRejectedValue(new Error('interrupted'))],
  ['another mint', 'https://other.test', () => {}],
  ['an invalid URL', 'mint', () => {}],
  ['full storage', mint, () => vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('quota'); })],
  ['a deposit started during the scan', mint, () => scan.mockImplementation(async () => {
    const journal = JSON.parse(storage.get(key)!);
    journal.proofs = [{ id: a, amount: 1, secret: 's', C: 'c' }];
    storage.set(key, JSON.stringify(journal));
    return { findings: [found(a, 0, 1, 'UNSPENT')] };
  })],
])('keeps the existing words after %s', async (_, url, arrange) => {
  ensureSeed();
  const original = recoveryWords();
  arrange();
  await expect(restoreWallet({ words, mint: url })).rejects.toThrow();
  expect(recoveryWords() === original).toBe(true);
});
