import { mnemonicToSeedWebcrypto } from '@scure/bip39';
import { getMintUrl } from './config.js';
import { seedFingerprint } from './output-plan.js';
import { initializeDerivation, walletExists } from './payment-journal.js';
import { discoverProofs } from './proof-discovery.js';
import { sealPhrase, vaultStatus } from './seed-vault.js';
import { requireWalletOwner } from './wallet-ownership.js';

export interface RestoreOptions {
  words: string;
  mint: string;
  /** New local password. Unrelated to the one used on the previous device. */
  password: string;
  gapLimit?: number;
}

function requireEmptyWallet() {
  requireWalletOwner();
  if (walletExists() || vaultStatus() !== 'empty') throw new Error('Restore requires an empty wallet.');
}

/** Every unspent proof is credited, even one already handed to a streamer who has not claimed it yet. */
export async function restoreWallet({ words, mint, password, gapLimit = 2000 }: RestoreOptions) {
  requireEmptyWallet();
  if (mint !== getMintUrl()) throw new Error('This app is configured for a different mint.');
  const phrase = words.trim().split(/\s+/).join(' ');
  const { findings } = await discoverProofs(phrase, { gapLimit });
  // A valid but mistyped phrase looks exactly like this. Leave the wallet untouched.
  if (!findings.length) throw new Error('No wallet activity found for these words at this mint.');

  const next: Record<string, number> = {};
  const sats = { UNSPENT: 0, PENDING: 0, SPENT: 0 };
  for (const { counter, proof, state } of findings) {
    next[proof.id] = Math.max(next[proof.id] ?? 0, counter + 1);
    sats[state] += proof.amount;
  }
  const proofs = findings.filter(f => f.state === 'UNSPENT').map(f => f.proof);
  const seed = await mnemonicToSeedWebcrypto(phrase);
  const seedId = await seedFingerprint(seed).finally(() => seed.fill(0));
  const vault = await sealPhrase(phrase, password);

  // No await below: either both records are saved or neither is.
  requireEmptyWallet();
  vault.store();
  try { initializeDerivation({ mint, seedId, next }, proofs); }
  catch (error) {
    vault.discard();
    throw error;
  }
  return { restored: sats.UNSPENT, pending: sats.PENDING };
}
