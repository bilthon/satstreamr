import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mnemonicToSeedSync, validateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { createSeedDraft, revealPhrase, vaultStatus, withWalletSeed } from './seed-vault.js';
import { requireWalletOwner } from './wallet-ownership.js';

vi.mock('./wallet-ownership.js', () => ({ requireWalletOwner: vi.fn() }));
const password = 'test-only local password';
let stored: string | null;
beforeEach(() => {
  stored = null;
  vi.mocked(requireWalletOwner).mockReset();
  vi.stubGlobal('localStorage', {
    getItem: () => stored,
    setItem: (_: string, value: string) => { stored = value; },
  });
});

afterEach(() => vi.unstubAllGlobals());

async function setup() {
  const draft = createSeedDraft();
  await draft.save(draft.phrase, password, new AbortController().signal);
  return draft.phrase;
}

it('persists only ciphertext and derives the standard BIP-39 seed independently of the local password', async () => {
  const phrase = await setup();
  expect(phrase.split(' ').length).toBe(12);
  expect(validateMnemonic(phrase, wordlist)).toBe(true);
  expect(stored?.includes(phrase) || stored?.includes(password)).toBe(false);
  expect(vaultStatus()).toBe('locked');
  expect(await revealPhrase(password) === phrase).toBe(true);
  const bytes = await withWalletSeed(password, async seed => {
    expect(Buffer.from(seed).equals(mnemonicToSeedSync(phrase))).toBe(true);
    return seed;
  });
  expect(bytes.every(byte => byte === 0)).toBe(true);
});

it('refuses missing confirmation, short passwords and cancellation without committing', async () => {
  const draft = createSeedDraft();
  const cancel = new AbortController();
  await expect(draft.save('', password, cancel.signal)).rejects.toThrow('Words do not match');
  await expect(draft.save(draft.phrase, 'short', cancel.signal)).rejects.toThrow('12 characters');
  const saving = draft.save(draft.phrase, password, cancel.signal);
  cancel.abort();
  await expect(saving).rejects.toThrow('not saved');
  expect(vaultStatus()).toBe('empty');
});

it('never replaces an existing, corrupt or unknown record', async () => {
  const stale = createSeedDraft();
  const phrase = await setup();
  await expect(stale.save(stale.phrase, password, new AbortController().signal)).rejects.toThrow();
  expect(await revealPhrase(password) === phrase).toBe(true);
  await expect(revealPhrase('wrong')).rejects.toThrow('Could not unlock');
  stored = stored!.slice(0, -1) + (stored!.endsWith('A') ? 'B' : 'A');
  await expect(revealPhrase(password)).rejects.toThrow('Could not unlock');
  expect(createSeedDraft).toThrow();
  stored = 'v2:unknown';
  expect(vaultStatus()).toBe('unavailable');
  expect(createSeedDraft).toThrow();
  expect(stored).toBe('v2:unknown');
});

it('rechecks ownership after encryption and fails closed on a storage error', async () => {
  const draft = createSeedDraft();
  const save = () => draft.save(draft.phrase, password, new AbortController().signal);
  vi.mocked(requireWalletOwner).mockImplementationOnce(() => { throw new Error('lost lock'); });
  await expect(save()).rejects.toThrow('not saved');
  vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('quota'); });
  await expect(save()).rejects.toThrow('not saved');
  expect(stored).toBeNull();
});
