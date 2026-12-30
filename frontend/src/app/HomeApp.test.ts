// @vitest-environment jsdom
import { createApp, nextTick, type App } from 'vue';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import HomeApp from './HomeApp.vue';
import QRCode from 'qrcode';
import type { HomeWallet, HomeWalletSnapshot, WalletStatus } from '../payments/home-wallet.js';

vi.mock('qrcode', () => ({ default: { toCanvas: vi.fn().mockResolvedValue(undefined) } }));

const MINT = 'https://mint.example.com';
let app: App | undefined;
let root: HTMLDivElement;
let wallet: HomeWallet;
let navigate: ReturnType<typeof vi.fn>;
let unsubscribe: ReturnType<typeof vi.fn>;
let notify: (snapshot: HomeWalletSnapshot) => void;
let balance = 2350;

const snapshot = (): HomeWalletSnapshot => ({
  balance,
  cashu: { denominations: [{ amount: 16, count: 2, subtotal: 32 }], proofCount: 2 },
});

const control = <T extends HTMLElement = HTMLElement>(id: string): T => root.querySelector<T>(`#${id}`)!;
const visible = (id: string): boolean => !control(id).hidden;
const flush = async (): Promise<void> => { for (let i = 0; i < 8; i++) await nextTick(); };
async function click(id: string): Promise<void> { control(id).click(); await flush(); }
async function input(id: string, value: string): Promise<void> {
  control<HTMLInputElement>(id).value = value;
  control(id).dispatchEvent(new Event('input', { bubbles: true }));
  await flush();
}
function encodeInvite(invite: object): string { return encodeURIComponent(btoa(JSON.stringify(invite))); }
function mount(search = ''): void {
  app = createApp(HomeApp, { wallet, navigate, search, mintUrl: MINT });
  app.mount(root);
}

beforeEach(() => {
  // jsdom has no dialog methods. Native focus and Escape behavior are covered in Playwright.
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  localStorage.clear(); sessionStorage.clear();
  balance = 2350;
  root = document.createElement('div'); document.body.append(root);
  navigate = vi.fn(); unsubscribe = vi.fn();
  vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: true }));
  wallet = {
    recoverPreparation: vi.fn(),
    recoverDeposits: vi.fn(),
    recoverWithdrawal: vi.fn(),
    listStreamPayments: () => [],
    checkStreamPayments: vi.fn(),
    snapshot,
    subscribe: vi.fn(listener => { notify = listener; return unsubscribe; }),
    estimateWithdrawal: vi.fn().mockResolvedValue({ maxAmount: 29, balance: 32, inputFee: 1, lightningBuffer: 2 }),
    deposit: vi.fn().mockResolvedValue('paid'),
    withdraw: vi.fn().mockResolvedValue({ message: 'Payment sent!', variant: 'success' }),
  };
});
afterEach(() => {
  app?.unmount(); app = undefined; root.remove(); vi.useRealTimers(); vi.unstubAllGlobals();
});

it('renders balance everywhere, lists denominations and unsubscribes on unmount', async () => {
  mount();
  expect(control('bar-balance').textContent).toContain('2,350');
  await click('wallet-btn');
  expect(control('w-balance').textContent).toContain('2,350');
  expect(visible('w-empty')).toBe(false);
  await click('tok-toggle');
  expect(visible('tok-list')).toBe(true);
  expect(control('tok-list').textContent).toContain('16');
  expect(control('tok-list').textContent).toContain('× 2');

  notify({ balance: 0, cashu: { denominations: [], proofCount: 0 } });
  await flush();
  expect(control('bar-balance').textContent).toContain('0');
  expect(visible('w-empty')).toBe(true);
  expect(control('tok-list').textContent).toContain('No tokens');

  app!.unmount(); app = undefined;
  expect(unsubscribe).toHaveBeenCalledOnce();
});

it('shows real session history with pagination and an empty state', async () => {
  const records = Array.from({ length: 12 }, (_, i) => ({
    sessionId: `s${i}`, role: i % 3 === 1 ? 'viewer' : 'tutor',
    startedAt: '2026-01-01T09:00:00Z', durationSeconds: 65 + i * 60, totalSats: 600, totalChunks: 1,
  }));
  localStorage.setItem('satstreamr_session_history', JSON.stringify(records));
  mount();
  expect(control('hist-count').textContent).toContain('Showing 5 of 12');
  expect(root.querySelectorAll('.history-row').length).toBe(5);
  expect(control('hist-list').textContent).toContain('Earned');
  expect(control('hist-list').textContent).toContain('Spent');
  await click('hist-more');
  expect(root.querySelectorAll('.history-row').length).toBe(10);
  await click('hist-more');
  expect(root.querySelectorAll('.history-row').length).toBe(12);
  expect(visible('hist-more')).toBe(false);
});

it('shows the empty history state with no records', () => {
  mount();
  expect(visible('hist-empty')).toBe(true);
  expect(root.querySelectorAll('.history-row').length).toBe(0);
});

it('go live navigates to the setup page without a balance', async () => {
  mount();
  await click('start-streaming-btn');
  expect(navigate).toHaveBeenCalledWith('/app/live');
});

it('routes a bare session ID straight to the session page and rejects junk', async () => {
  mount();
  await click('join-btn');
  expect(control('join-error').textContent).toContain('enter an invite link or session ID');
  expect(navigate).not.toHaveBeenCalled();

  await input('session-id-input', 'abc123xyz');
  await click('join-btn');
  expect(navigate).toHaveBeenCalledWith('/app/session?session=abc123xyz');

  navigate.mockClear();
  await input('session-id-input', '??');
  await click('join-btn');
  expect(control('join-error').textContent).toContain("doesn't look like");
  expect(navigate).not.toHaveBeenCalled();
});

it('opens the terms directly from an invite link and shows the configured mint', async () => {
  const invite = { sessionId: 'abc', rateSatsPerInterval: 5, intervalSeconds: 5, mintUrl: '<img src=x onerror=alert(1)>', freeSeconds: 30 };
  mount(`?join=${encodeInvite(invite)}`); await flush();
  expect(visible('confirm')).toBe(true);
  expect(control('confirm-title').textContent).toContain('what this stream costs');
  // The mint shown is always the app's configured mint, never the invite's.
  expect(control('cstep-confirm').textContent).toContain(MINT);
  expect(control('cstep-confirm').textContent).toContain('60'); // sats/min at 5 per 5 s
  expect(control('confirm').querySelector('img')).toBeNull();
});

it('shows an error for a malformed invite link', async () => {
  mount('?join=not-base64!!'); await flush();
  expect(visible('confirm')).toBe(false);
  expect(control('join-error').textContent).toContain("doesn't look like");
});

it('accepting the terms stores consent in pending_join and opens the session', async () => {
  const invite = { sessionId: 'room42', rateSatsPerInterval: 5, intervalSeconds: 5, mintUrl: MINT, freeSeconds: 30 };
  mount(`?join=${encodeInvite(invite)}`); await flush();
  expect(visible('c-join')).toBe(true);
  expect(visible('c-deposit')).toBe(false);
  await click('c-join');
  expect(JSON.parse(sessionStorage.getItem('pending_join')!)).toEqual({ ...invite, consented: true });
  expect(navigate).toHaveBeenCalledWith('/app/session?session=room42');
});

// rate=5 / interval=5 -> 60 sats/min; one payment = 5 sats; 5 minutes = 300 sats.
const invite = { sessionId: 'r', rateSatsPerInterval: 5, intervalSeconds: 5, mintUrl: MINT, freeSeconds: 0 };

it('offers Deposit to join and hides Join when the balance cannot pay once', async () => {
  balance = 3; // below the 5-sat rate
  mount(`?join=${encodeInvite(invite)}`); await flush();
  expect(visible('c-deposit')).toBe(true);
  expect(visible('c-join')).toBe(false);
  expect(visible('c-cant')).toBe(true);
});

it('keeps Join available once the balance covers at least five minutes', async () => {
  balance = 300; // exactly five minutes at 60/min
  mount(`?join=${encodeInvite(invite)}`); await flush();
  expect(visible('c-join')).toBe(true);
  expect(visible('c-deposit')).toBe(false);
  expect(visible('c-low')).toBe(false);
  expect(visible('c-topup')).toBe(false);
});

it('warns and offers Top up first when the balance covers less than five minutes', async () => {
  balance = 120; // two minutes, can still pay
  mount(`?join=${encodeInvite(invite)}`); await flush();
  expect(visible('c-join')).toBe(true);
  expect(visible('c-low')).toBe(true);
  expect(visible('c-topup')).toBe(true);
});

it('tops up through HomeWallet.deposit and returns to the terms', async () => {
  vi.useFakeTimers();
  balance = 120;
  let finish!: (result: 'paid') => void;
  vi.mocked(wallet.deposit).mockImplementation((_amount, onInvoice) => {
    onInvoice('lnbc-top'); return new Promise(resolve => { finish = resolve; });
  });
  mount(`?join=${encodeInvite(invite)}`); await flush();
  await click('c-topup');
  expect(visible('cstep-deposit')).toBe(true);
  // The 30-minute preset is selected by default at 60 sats/min => 1,800 sats.
  await click('q-go');
  expect(wallet.deposit).toHaveBeenCalledWith(1800, expect.any(Function), expect.any(AbortSignal));
  expect(visible('cstep-invoice')).toBe(true);
  expect(control('q-amt').textContent).toContain('1,800');
  balance = 1920;
  finish('paid'); await flush();
  // Back on the terms step, Join is now visible.
  expect(visible('cstep-confirm')).toBe(true);
  expect(visible('c-join')).toBe(true);
});

it('validates deposit input, displays invoice, celebrates payment and resets', async () => {
  vi.useFakeTimers();
  let finish!: (result: 'paid') => void;
  vi.mocked(wallet.deposit).mockImplementation((_amount, onInvoice) => {
    onInvoice('lnbc-test'); return new Promise(resolve => { finish = resolve; });
  });
  mount();
  await click('wallet-btn'); await click('wallet-deposit-btn');
  await click('deposit-generate-btn');
  expect(control('dep-err').textContent).toContain('valid amount');
  expect(wallet.deposit).not.toHaveBeenCalled();

  await input('deposit-amount-input', '16'); await click('deposit-generate-btn');
  const canvas = root.querySelector<HTMLCanvasElement>('#dep-invoice canvas')!;
  expect(QRCode.toCanvas).toHaveBeenCalledWith(canvas, 'lightning:lnbc-test', { width: 200 });
  expect(visible('dep-invoice')).toBe(true);

  balance = 16; finish('paid'); await flush();
  expect(visible('dep-paid')).toBe(true);
  await vi.advanceTimersByTimeAsync(8_000); await flush();
  expect(visible('dep-form')).toBe(true);
});

it('focuses the deposit amount on open and reset', async () => {
  vi.mocked(wallet.deposit).mockImplementation((_amount, onInvoice) => {
    onInvoice('lnbc-test'); return new Promise(() => {});
  });
  mount();
  await click('wallet-btn'); await click('wallet-deposit-btn');
  expect(document.activeElement).toBe(control('deposit-amount-input'));
  await input('deposit-amount-input', '16'); await click('deposit-generate-btn');
  await click('deposit-reset-btn');
  expect(document.activeElement).toBe(control('deposit-amount-input'));
});

it('draws confetti on the deposit canvas and cancels animation on close', async () => {
  vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: false }));
  const requestFrame = vi.fn<(callback: FrameRequestCallback) => number>().mockReturnValue(17);
  const cancelFrame = vi.fn();
  vi.stubGlobal('requestAnimationFrame', requestFrame);
  vi.stubGlobal('cancelAnimationFrame', cancelFrame);
  const context = {
    clearRect: vi.fn(), save: vi.fn(), translate: vi.fn(), rotate: vi.fn(),
    fillRect: vi.fn(), restore: vi.fn(), globalAlpha: 1, fillStyle: '',
  };
  const getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext')
    .mockReturnValue(context as unknown as CanvasRenderingContext2D);
  try {
    mount();
    await click('wallet-btn'); await click('wallet-deposit-btn');
    Object.defineProperties(control('dep'), {
      offsetWidth: { value: 400, configurable: true },
      offsetHeight: { value: 500, configurable: true },
    });
    await input('deposit-amount-input', '16'); await click('deposit-generate-btn');

    const canvas = root.querySelector<HTMLCanvasElement>('.deposit-confetti-canvas')!;
    expect(canvas).not.toBeNull();
    expect(canvas.width).toBe(400);
    expect(canvas.height).toBe(500);
    requestFrame.mock.calls[0]![0](performance.now());
    expect(context.fillRect).toHaveBeenCalledTimes(40);

    await click('wallet-close-btn');
    expect(cancelFrame).toHaveBeenCalledWith(17);
    expect(root.querySelector('.deposit-confetti-canvas')).toBeNull();
  } finally {
    getContext.mockRestore();
  }
});

it('shows escaped deposit failures and re-enables controls', async () => {
  vi.mocked(wallet.deposit).mockRejectedValue(new Error('Failed: <img src=x>'));
  mount();
  await click('wallet-btn'); await click('wallet-deposit-btn');
  await input('deposit-amount-input', '16'); await click('deposit-generate-btn');
  expect(control('dep-err').textContent).toContain('<img src=x>');
  expect(control('dep-err').querySelector('img')).toBeNull();
  expect(control<HTMLButtonElement>('deposit-generate-btn').disabled).toBe(false);
});

it('displays invoice expiry and re-enables the deposit control', async () => {
  vi.mocked(wallet.deposit).mockResolvedValue('expired');
  mount();
  await click('wallet-btn'); await click('wallet-deposit-btn');
  await input('deposit-amount-input', '16'); await click('deposit-generate-btn');
  expect(control('dep-err').textContent).toContain('expired');
  expect(control<HTMLButtonElement>('deposit-generate-btn').disabled).toBe(false);
});

it.each(['close', 'toggle', 'switch', 'unmount'])('detaches the deposit view on %s and ignores a late invoice', async action => {
  let signal!: AbortSignal;
  let lateInvoice!: (invoice: string) => void;
  let finish!: (result: 'paid') => void;
  vi.mocked(wallet.deposit).mockImplementation((_amount, invoice, s) => {
    lateInvoice = invoice; signal = s!; return new Promise(resolve => { finish = resolve; });
  });
  mount();
  await click('wallet-btn'); await click('wallet-deposit-btn');
  await input('deposit-amount-input', '16'); await click('deposit-generate-btn');

  if (action === 'unmount') { app!.unmount(); app = undefined; }
  else if (action === 'close') await click('wallet-close-btn');
  else if (action === 'toggle') await click('wallet-deposit-btn');
  else await click('wallet-withdraw-btn');

  expect(signal.aborted).toBe(true);
  lateInvoice('lnbc-late'); finish('paid'); await flush();
  if (action !== 'unmount') {
    expect(visible('dep-paid')).toBe(false);
    expect(visible('dep-invoice')).toBe(false);
  }
});

it.each(['success', 'error'] as const)('withdraws through the wallet contract and renders %s', async variant => {
  const result: WalletStatus = { variant, message: variant === 'success' ? 'Payment sent!' : 'Payment failed: offline.' };
  vi.mocked(wallet.withdraw).mockResolvedValue(result);
  mount();
  await click('wallet-btn'); await click('wallet-withdraw-btn');
  expect(control('wd').textContent).toContain('29');

  await click('withdraw-pay-btn');
  expect(control('wd-err').textContent).toContain('Please paste');
  await input('withdraw-invoice-input', ' lnbc-test '); await click('withdraw-pay-btn');
  expect(wallet.withdraw).toHaveBeenCalledWith('lnbc-test', expect.any(Function));
  if (variant === 'success') {
    expect(visible('wd-done')).toBe(true);
    expect(control('wd-done').textContent).toContain('Payment sent!');
  } else {
    expect(visible('wd-done')).toBe(false);
    expect(control('wd-err').textContent).toBe(result.message);
    expect(control<HTMLInputElement>('withdraw-invoice-input').value).toBe(' lnbc-test ');
  }
});

it('copies the deposit invoice and clears its timer on unmount', async () => {
  vi.useFakeTimers();
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  vi.mocked(wallet.deposit).mockImplementation((_amount, invoice) => {
    invoice('lnbc-test'); return new Promise(() => {});
  });
  mount();
  await click('wallet-btn'); await click('wallet-deposit-btn');
  await input('deposit-amount-input', '16'); await click('deposit-generate-btn');
  await click('deposit-copy-btn');
  expect(writeText).toHaveBeenCalledWith('lnbc-test');
  expect(control('deposit-copy-btn').textContent).toContain('Copied');
  app!.unmount(); app = undefined;
  await vi.advanceTimersByTimeAsync(0);
  expect(vi.getTimerCount()).toBe(0);
});

it('blocks only an invoice the balance cannot cover, until the invoice or the balance changes', async () => {
  const pay = () => control<HTMLButtonElement>('withdraw-pay-btn');
  mount();
  await click('wallet-btn'); await click('wallet-withdraw-btn');
  vi.mocked(wallet.withdraw).mockResolvedValue({ message: 'Failed to get withdrawal quote.', variant: 'error' });
  await input('withdraw-invoice-input', 'lnbc-big'); await click('withdraw-pay-btn');
  expect(pay().disabled).toBe(false);
  vi.mocked(wallet.withdraw).mockResolvedValue({ message: 'Balance too low', variant: 'error', balanceTooLow: true });
  await click('withdraw-pay-btn');
  expect(pay().disabled).toBe(true);
  expect(control('wd-err').classList.contains('error-text')).toBe(true);
  await input('withdraw-invoice-input', 'lnbc-small');
  expect(pay().disabled).toBe(false);
  expect(visible('wd-err')).toBe(false);
  await input('withdraw-invoice-input', 'lnbc-big'); await click('withdraw-pay-btn');
  expect(pay().disabled).toBe(true);
  balance += 500; notify(snapshot()); await flush();
  expect(pay().disabled).toBe(false);
});

it('ignores a withdrawal estimate that resolves after reopening the panel', async () => {
  let finish!: (value: { maxAmount: number; balance: number; inputFee: number; lightningBuffer: number }) => void;
  vi.mocked(wallet.estimateWithdrawal).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  mount();
  await click('wallet-btn');
  await click('wallet-withdraw-btn'); await click('wallet-withdraw-btn'); await click('wallet-withdraw-btn');
  expect(control('wd').textContent).toContain('29');
  finish({ maxAmount: 999, balance: 1000, inputFee: 0, lightningBuffer: 1 }); await flush();
  expect(control('wd').textContent).toContain('29');
});

it('links to the technical page from the app bar', () => {
  mount();
  const link = [...root.querySelectorAll<HTMLAnchorElement>('a')].find(a => a.getAttribute('href') === '/how-it-works');
  expect(link?.textContent).toContain('Technical details');
});
