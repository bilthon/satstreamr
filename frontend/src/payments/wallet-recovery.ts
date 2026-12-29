import { getMintUrl } from '../lib/config.js';
import { readWalletJournal } from '../lib/payment-journal.js';
import { restoreWallet, type RestoreOptions } from '../lib/wallet-restore.js';
import { confirmWordsSaved, holdsNoFunds, recoveryWords } from '../lib/wallet-seed.js';
import { onBalanceChange } from '../lib/wallet-store.js';

export interface RecoveryStatus {
  /** `missing`: the wallet holds proofs created before recovery phrases existed. */
  phrase: 'missing' | 'unsaved' | 'saved';
  canRestore: boolean;
  hasFunds: boolean;
}

export interface WalletRecovery {
  mintUrl: string;
  status(): RecoveryStatus;
  subscribe(listener: () => void): () => void;
  words(): string;
  confirmSaved(): void;
  restore(options: RestoreOptions): Promise<{ restored: number; pending: number }>;
}

export const walletRecovery: WalletRecovery = {
  mintUrl: getMintUrl(),
  status() {
    const journal = readWalletJournal();
    return {
      phrase: !journal.derivation ? 'missing' : journal.derivation.saved ? 'saved' : 'unsaved',
      canRestore: holdsNoFunds(journal),
      hasFunds: journal.proofs.length > 0,
    };
  },
  subscribe: listener => onBalanceChange(listener),
  words: recoveryWords,
  confirmSaved: confirmWordsSaved,
  restore: restoreWallet,
};
