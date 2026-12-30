const LOCK_NAME = 'satstreamr_wallet_proofs';
export type WalletAccess = 'owner' | 'occupied' | 'unsupported';
let state: WalletAccess | 'idle' | 'requesting' | 'closed' = 'idle';

export function requireWalletOwner(): void {
  if (state !== 'owner') throw new Error('This tab does not control the wallet.');
}

// A fresh document must take over so old async callbacks never regain permission.
export function claimWallet(start: (access: WalletAccess) => void): () => void {
  if (state !== 'idle') throw new Error('Wallet access already requested in this document.');
  state = 'requesting';
  let release: (() => void) | undefined;
  function stop(): void {
    state = 'closed';
    release?.();
  }
  async function request(): Promise<void> {
    try {
      await navigator.locks.request(LOCK_NAME, { mode: 'exclusive', ifAvailable: true }, lock => {
        if (state === 'closed') return;
        state = lock ? 'owner' : 'occupied';
        start(state);
        if (lock) return new Promise<void>(resolve => { release = resolve; });
      });
    } catch (error) {
      if (state === 'closed') return;
      if (state !== 'requesting') {
        stop();
        throw error;
      }
      state = 'unsupported';
      start(state);
    }
  }
  void request();
  return stop;
}
