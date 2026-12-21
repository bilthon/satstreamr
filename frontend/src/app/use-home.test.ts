// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { nextTick } from 'vue';

const { unsubscribe, subscribe } = vi.hoisted(() => {
  const unsubscribe = vi.fn();
  return { unsubscribe, subscribe: vi.fn(() => unsubscribe) };
});
vi.mock('../payments/cashu-home-wallet.js', () => ({ cashuHomeWallet: {
  recoverPreparation: vi.fn(),
  recoverDeposits: vi.fn(),
  recoverWithdrawal: vi.fn(),
  snapshot: () => ({ balance: 0, cashu: { denominations: [], proofCount: 0 } }),
  subscribe,
} }));

it('cleans up on page exit and remounts on back-forward cache restoration without a wrapper', async () => {
  await import('../pages/home.js');
  // Mounted straight onto <body>: no wrapper element, app bar renders first.
  expect(document.body.firstElementChild?.tagName).toBe('HEADER');
  expect(document.querySelector('#start-streaming-btn')).not.toBeNull();
  window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
  expect(unsubscribe).toHaveBeenCalledOnce();
  window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
  await nextTick();
  expect(document.querySelector('#start-streaming-btn')).not.toBeNull();
  expect(subscribe).toHaveBeenCalledTimes(2);
  window.dispatchEvent(new PageTransitionEvent('pagehide'));
  expect(unsubscribe).toHaveBeenCalledTimes(2);
});
