import { assertSameMint } from './mint-guard.js';
import { readWalletJournal, type WalletJournal } from './payment-journal.js';
import { discoverProofs } from './proof-discovery.js';
import { requireWalletOwner } from './wallet-ownership.js';
import { holdsNoFunds, replaceSeed } from './wallet-seed.js';

export interface RestoreOptions {
  words: string;
  mint: string;
  gapLimit?: number;
}

function emptyWallet(): WalletJournal {
  requireWalletOwner();
  const journal = readWalletJournal();
  if (!holdsNoFunds(journal)) throw new Error('This wallet still holds funds. Withdraw them before restoring another one.');
  return journal;
}

/** Every unspent proof is credited, even one already handed to a streamer who has not claimed it yet. */
export async function restoreWallet({ words, mint, gapLimit = 2000 }: RestoreOptions): Promise<{ restored: number; pending: number }> {
  emptyWallet();
  try { assertSameMint(mint.trim()); }
  catch { throw new Error('Satstreamr does not use that mint. Check the mint URL.'); }
  const phrase = words.trim().toLowerCase().split(/\s+/).join(' ');
  const { findings } = await discoverProofs(phrase, { gapLimit });
  // A valid phrase from another wallet looks exactly like this. Leave the wallet untouched.
  if (!findings.length) throw new Error('No activity found for these words at this mint. Check the words and the mint URL.');

  const next: Record<string, number> = {};
  const sats = { UNSPENT: 0, PENDING: 0, SPENT: 0 };
  for (const { counter, proof, state } of findings) {
    next[proof.id] = Math.max(next[proof.id] ?? 0, counter + 1);
    sats[state] += proof.amount;
  }
  const proofs = findings.filter(f => f.state === 'UNSPENT').map(f => f.proof);
  replaceSeed(emptyWallet(), phrase, { proofs, next });
  return { restored: sats.UNSPENT, pending: sats.PENDING };
}
