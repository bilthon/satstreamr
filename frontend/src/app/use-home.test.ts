// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { requireWalletOwner } from '../lib/wallet-ownership.js';

const { unsubscribe, subscribe } = vi.hoisted(() => {
  const unsubscribe = vi.fn();
  return { unsubscribe, subscribe: vi.fn(() => unsubscribe) };
});
vi.mock('../payments/cashu-home-wallet.js', () => ({ cashuHomeWallet: {
  recoverPreparation: vi.fn(),
  recoverDeposits: vi.fn(),
  recoverWithdrawal: vi.fn(),
  listStreamPayments: () => [],
  checkStreamPayments: vi.fn(),
  snapshot: () => ({ balance: 0, cashu: { denominations: [], proofCount: 0 } }),
  subscribe,
} }));

it('cleans up on page exit and revokes access before entering the back-forward cache', async () => {
  Object.defineProperty(navigator, 'locks', { value: {
    request: async (name: string, _: LockOptions, grant: LockGrantedCallback<void>) => grant({ name, mode: 'exclusive' }),
  } });
  await import('../pages/home.js');
  // Mounted straight onto <body>: no wrapper element, app bar renders first.
  expect(document.body.firstElementChild?.tagName).toBe('HEADER');
  expect(document.querySelector('#start-streaming-btn')).not.toBeNull();
  window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
  expect(unsubscribe).toHaveBeenCalledOnce();
  expect(requireWalletOwner).toThrow();
  expect(subscribe).toHaveBeenCalledOnce();
});
