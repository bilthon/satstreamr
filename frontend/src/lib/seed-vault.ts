import { entropyToMnemonic, generateMnemonic, mnemonicToEntropy, mnemonicToSeedWebcrypto } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { requireWalletOwner } from './wallet-ownership.js';

const storageKey = 'satstreamr_seed_preview';
const encoder = new TextEncoder();
const binding = encoder.encode('satstreamr:seed-preview:v1:english');
const unlockError = 'Could not unlock the phrase. Check the password and stored data.';

// v1 contains a 16-byte salt, 12-byte IV and 16 bytes of encrypted entropy plus the GCM tag.
function read(): Uint8Array<ArrayBuffer> | null {
  const stored = localStorage.getItem(storageKey);
  if (stored === null) return null;
  if (!/^v1:[A-Za-z0-9+/]{80}$/.test(stored)) throw new Error('Invalid vault');
  return Uint8Array.from(atob(stored.slice(3)), c => c.charCodeAt(0));
}

export function vaultStatus(): 'empty' | 'locked' | 'unavailable' {
  try {
    if (!crypto.subtle) return 'unavailable';
    return read() ? 'locked' : 'empty';
  } catch { return 'unavailable'; }
}

async function localKey(password: string, salt: Uint8Array<ArrayBuffer>) {
  const material = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: 600_000, hash: 'SHA-256' }, material,
    { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
  );
}

/** Encrypts now so the caller can store the result synchronously with other records. */
export async function sealPhrase(phrase: string, password: string) {
  if (password.trim().length < 12) throw new Error('Use at least 12 characters.');
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await localKey(password, salt);
  const entropy = mnemonicToEntropy(phrase, wordlist);
  try {
    const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: binding }, key, entropy);
    const payload = btoa(String.fromCharCode(...salt, ...iv, ...new Uint8Array(ciphertext)));
    return {
      store() {
        requireWalletOwner();
        if (localStorage.getItem(storageKey) !== null) throw new Error('Vault exists');
        localStorage.setItem(storageKey, `v1:${payload}`);
      },
      discard() {
        if (localStorage.getItem(storageKey) === `v1:${payload}`) localStorage.removeItem(storageKey);
      },
    };
  } finally { entropy.fill(0); }
}

export function createSeedDraft() {
  requireWalletOwner();
  if (vaultStatus() !== 'empty') throw new Error('Cannot create a new phrase.');
  const phrase = generateMnemonic(wordlist, 128);
  return {
    phrase,
    async save(confirmation: string, password: string, signal: AbortSignal): Promise<void> {
      if (confirmation.trim().split(/\s+/).join(' ') !== phrase) throw new Error('Words do not match. Check the order.');
      if (password.trim().length < 12) throw new Error('Use at least 12 characters.');
      try {
        const vault = await sealPhrase(phrase, password);
        signal.throwIfAborted();
        vault.store();
      } catch { throw new Error('Phrase not saved. Check wallet access and browser storage.'); }
    },
  };
}

export async function revealPhrase(password: string): Promise<string> {
  requireWalletOwner();
  try {
    const data = read();
    if (!data) throw new Error();
    const key = await localKey(password, data.slice(0, 16));
    const entropy = new Uint8Array(await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: data.slice(16, 28), additionalData: binding }, key, data.slice(28),
    ));
    try {
      requireWalletOwner();
      return entropyToMnemonic(entropy, wordlist);
    } finally { entropy.fill(0); }
  } catch { throw new Error(unlockError); }
}

export async function withWalletSeed<T>(password: string, use: (seed: Uint8Array) => Promise<T>): Promise<T> {
  const seed = await mnemonicToSeedWebcrypto(await revealPhrase(password));
  try {
    requireWalletOwner();
    return await use(seed);
  } finally { seed.fill(0); }
}
