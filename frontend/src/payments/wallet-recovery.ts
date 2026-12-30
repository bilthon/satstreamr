import { getMintUrl } from '../lib/config.js';
import { readWalletJournal } from '../lib/payment-journal.js';
import { migrateProofs, quoteMigration, type MigrationQuote, type OnProgress } from '../lib/wallet-migration.js';
import { restoreWallet, type RestoreOptions } from '../lib/wallet-restore.js';
import { confirmWordsSaved, holdsNoFunds, recoveryWords, uncoveredProofs } from '../lib/wallet-seed.js';
import { onBalanceChange } from '../lib/wallet-store.js';

export interface RecoveryStatus {
  /** `missing` only if the phrase could not be stored in this browser. */
  phrase: 'missing' | 'unsaved' | 'saved';
  /** Sats received before the phrase existed. The words cannot restore them yet. */
  uncovered: number;
  canRestore: boolean;
  hasFunds: boolean;
}

export interface WalletRecovery {
  mintUrl: string;
  status(): RecoveryStatus;
  subscribe(listener: () => void): () => void;
  words(): string;
  confirmSaved(): void;
  quoteMigration(onProgress: OnProgress): Promise<MigrationQuote>;
  migrate(maxFee: number, onProgress: OnProgress): Promise<{ moved: number; alreadySpent: number }>;
  restore(options: RestoreOptions): Promise<{ restored: number; pending: number }>;
}

export const walletRecovery: WalletRecovery = {
  mintUrl: getMintUrl(),
  status() {
    const journal = readWalletJournal();
    return {
      phrase: !journal.derivation ? 'missing' : journal.derivation.saved ? 'saved' : 'unsaved',
      uncovered: uncoveredProofs(journal).reduce((sum, proof) => sum + proof.amount, 0),
      canRestore: holdsNoFunds(journal),
      hasFunds: journal.proofs.length > 0,
    };
  },
  subscribe: listener => onBalanceChange(listener),
  words: recoveryWords,
  confirmSaved: confirmWordsSaved,
  quoteMigration,
  migrate: migrateProofs,
  restore: restoreWallet,
};
