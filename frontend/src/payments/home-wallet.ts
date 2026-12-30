/** Home's application interface. Cashu details are display data, never bearer proofs. */
export interface HomeWalletSnapshot {
  balance: number;
  reservedPreparationSats?: number;
  pendingWithdrawal?: { amount: number; reserved: number };
  pendingDeposits?: { count: number; amount: number };
  cashu: {
    denominations: { amount: number; count: number; subtotal: number }[];
    proofCount: number;
  };
}

export interface WithdrawalEstimate {
  maxAmount: number;
  inputFee: number;
  lightningBuffer: number;
  balance: number;
}

export interface WalletStatus {
  message: string;
  variant: 'info' | 'success' | 'error' | 'warning';
  /** The same invoice cannot succeed until the balance grows. Other failures may be retried. */
  balanceTooLow?: true;
}

export interface StreamPayment {
  session: string;
  chunkId: number;
  direction: 'Incoming' | 'Outgoing';
  amount: number | null;
  status: 'pending' | 'unspent' | 'spent' | 'unresolved' | 'credited' | 'otherMint';
}

export interface HomeWallet {
  listStreamPayments(): StreamPayment[];
  checkStreamPayments(): Promise<StreamPayment[]>;
  snapshot(): HomeWalletSnapshot;
  recoverPreparation(): Promise<void>;
  recoverDeposits(): Promise<void>;
  recoverWithdrawal(): Promise<{ paid: boolean; changeSats: number }>;
  subscribe(listener: (snapshot: HomeWalletSnapshot) => void): () => void;
  estimateWithdrawal(): Promise<WithdrawalEstimate>;
  /** Abort suppresses invoice display, not wallet completion after quote submission.
   * Polling continues to paid/expiry; paid quotes mint/credit even after view cleanup.
   * Only a pre-aborted request is cancelled before submission.
   */
  deposit(amount: number, onInvoice: (invoice: string) => void, signal: AbortSignal): Promise<'paid' | 'expired' | 'cancelled'>;
  /** Once submitted, withdrawal completes/rolls back independently of view lifetime. */
  withdraw(invoice: string, onProgress: (status: WalletStatus) => void): Promise<WalletStatus>;
}
