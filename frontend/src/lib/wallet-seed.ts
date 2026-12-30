import type { Proof } from '@cashu/cashu-ts';
import { generateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { getMintUrl } from './config.js';
import { readWalletJournal, type ClaimPlan, type WalletJournal } from './payment-journal.js';
import { setChunkPlan, updateWallet } from './wallet-store.js';

/** True when replacing the seed cannot strand funds. Invoices without a plan and past payments are kept. */
export function holdsNoFunds(journal: WalletJournal): boolean {
  return !journal.proofs.length && !journal.preparation && !journal.withdrawal
    && (journal.deposits ?? []).every(deposit => deposit.plan === null)
    && Object.values(journal.receipts).every(receipt => receipt.kind === 'credited');
}

/** Every secret the wallet holds or may still receive from an operation in progress. */
export function walletSecrets(journal: WalletJournal): Set<string> {
  const { proofs, preparation, withdrawal, deposits = [], receipts } = journal;
  const plans: (ClaimPlan | null | undefined)[] = [preparation?.plan, withdrawal?.plan, ...deposits.map(deposit => deposit.plan),
    ...Object.values(receipts).map(receipt => receipt.kind === 'pending' ? receipt.plan : null)];
  return new Set([
    ...[...proofs, ...preparation?.inputs ?? [], ...withdrawal?.inputs ?? []].map(proof => proof.secret),
    ...plans.flatMap(plan => plan?.outputs ?? []).map(output => new TextDecoder().decode(new Uint8Array(output.secret))),
  ]);
}

/** Secrets are random, so a 48-bit prefix identifies one. Large wallets have no room for full copies. */
export const secretKey = (secret: string): string => secret.slice(0, 12);

export function uncoveredProofs(journal: WalletJournal): Proof[] {
  const uncovered = new Set(journal.derivation?.uncovered);
  return journal.proofs.filter(proof => uncovered.has(secretKey(proof.secret)));
}

/** Gives a wallet its words. From then on new proofs are recoverable, and older ones are listed as uncovered. */
export function ensureSeed(): void {
  if (readWalletJournal().derivation) return;
  try { addSeed(); }
  catch {
    // Storage may be full. Prepared payment groups are a cache that the next session rebuilds.
    setChunkPlan(0, []);
    addSeed();
  }
}

function addSeed(): void {
  updateWallet(journal => {
    const uncovered = [...walletSecrets(journal)].map(secretKey);
    Object.assign(journal, {
      version: 2,
      derivation: { mint: getMintUrl(), words: generateMnemonic(wordlist, 128), next: {}, ...(uncovered.length ? { uncovered } : {}) },
    });
  });
}

/** Installs a restored wallet over an empty one. */
export function replaceSeed(expected: WalletJournal, words: string, restored: { proofs: Proof[]; next: Record<string, number> }): void {
  updateWallet(journal => {
    if (JSON.stringify(journal) !== JSON.stringify(expected)) throw new Error('Wallet changed. Try again.');
    Object.assign(journal, {
      version: 2,
      proofs: restored.proofs,
      derivation: { mint: getMintUrl(), words, next: restored.next, saved: true },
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
