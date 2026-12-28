import { generateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { getMintUrl } from './config.js';
import { readWalletJournal, type WalletJournal } from './payment-journal.js';
import { updateWallet } from './wallet-store.js';

/** True when replacing the seed cannot strand funds. Invoices without a plan and past payments are kept. */
export function holdsNoFunds(journal: WalletJournal): boolean {
  return !journal.proofs.length && !journal.preparation && !journal.withdrawal
    && (journal.deposits ?? []).every(deposit => deposit.plan === null)
    && Object.values(journal.receipts).every(receipt => receipt.kind === 'credited');
}

/** Gives empty wallets a seed. Wallets holding older random proofs keep them and get one once emptied. */
export function ensureSeed(): void {
  const journal = readWalletJournal();
  if (journal.derivation || !holdsNoFunds(journal)) return;
  replaceSeed(journal, generateMnemonic(wordlist, 128));
}

export function replaceSeed(expected: WalletJournal, words: string, restored?: Pick<WalletJournal, 'proofs'> & { next: Record<string, number> }): void {
  updateWallet(journal => {
    if (JSON.stringify(journal) !== JSON.stringify(expected)) throw new Error('Wallet changed. Try again.');
    Object.assign(journal, {
      version: 2,
      proofs: restored?.proofs ?? [],
      derivation: { mint: getMintUrl(), words, next: restored?.next ?? {}, ...(restored ? { saved: true } : {}) },
    });
  });
}

export function recoveryWords(): string {
  const words = readWalletJournal().derivation?.words;
  if (!words) throw new Error('This wallet has no recovery phrase.');
  return words;
}

export function confirmWordsSaved(): void {
  updateWallet(({ derivation }) => { if (derivation) derivation.saved = true; });
}
