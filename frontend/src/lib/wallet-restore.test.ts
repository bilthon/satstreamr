import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { generateMnemonic, mnemonicToSeedSync } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { seedFingerprint } from './output-plan.js';
import { readWalletJournal, walletExists } from './payment-journal.js';
import { revealPhrase, vaultStatus } from './seed-vault.js';
import { restoreWallet } from './wallet-restore.js';

const scan = vi.hoisted(() => vi.fn());
vi.mock('./proof-discovery.js', () => ({ discoverProofs: scan }));
vi.mock('./wallet-ownership.js', () => ({ requireWalletOwner: vi.fn() }));
const mint = 'http://127.0.0.1:13338';
const words = generateMnemonic(wordlist, 128);
const password = 'a new local password';
const [a, b] = ['00aaaaaaaaaaaaaa', '00bbbbbbbbbbbbbb'];
const found = (id: string, counter: number, amount: number, state: string) =>
  ({ counter, state, proof: { id, amount, secret: `${id}-${counter}`, C: 'point' } });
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

it('credits only unspent proofs and resumes each keyset after its last signature', async () => {
  expect(await restoreWallet({ words: `  ${words.replaceAll(' ', '\n')} `, mint, password })).toEqual({ restored: 10, pending: 16 });
  const journal = readWalletJournal();
  expect(journal.proofs.map(p => p.amount)).toEqual([8, 2]);
  expect(journal.derivation).toEqual({ mint, seedId: await seedFingerprint(mnemonicToSeedSync(words)), next: { [a]: 8, [b]: 2 } });
  expect(await revealPhrase(password) === words).toBe(true);
  await expect(restoreWallet({ words, mint, password })).rejects.toThrow('empty wallet');
  expect(readWalletJournal()).toEqual(journal);
});

it.each([
  ['no activity', { }, () => scan.mockResolvedValue({ findings: [] })],
  ['an interrupted scan', { }, () => scan.mockRejectedValue(new Error('Discovery incomplete'))],
  ['another mint', { mint: 'https://other.test' }, () => {}],
  ['a short password', { password: 'short' }, () => {}],
])('leaves the wallet empty after %s', async (_, options, arrange) => {
  arrange();
  await expect(restoreWallet({ words, mint, password, ...options })).rejects.toThrow();
  expect(storage.size).toBe(0);
});

it('removes the saved phrase if the wallet cannot be stored, then allows a retry', async () => {
  const write = localStorage.setItem.bind(localStorage);
  const spy = vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
    if (key === 'satstreamr_wallet_proofs') throw new Error('quota');
    write(key, value);
  });
  await expect(restoreWallet({ words, mint, password })).rejects.toThrow('quota');
  expect([walletExists(), vaultStatus()]).toEqual([false, 'empty']);
  spy.mockRestore();
  expect(await restoreWallet({ words, mint, password })).toMatchObject({ restored: 10 });
});

it('does not overwrite a wallet created during the scan', async () => {
  scan.mockImplementation(async () => {
    storage.set('satstreamr_wallet_proofs', '[]');
    return { findings: [found(a, 0, 1, 'UNSPENT')] };
  });
  await expect(restoreWallet({ words, mint, password })).rejects.toThrow('empty wallet');
  expect([...storage]).toEqual([['satstreamr_wallet_proofs', '[]']]);
});
