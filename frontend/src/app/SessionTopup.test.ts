// @vitest-environment jsdom
import { createApp, nextTick, type App } from 'vue';
import { afterEach, expect, it, vi } from 'vitest';
import SessionTopup from './SessionTopup.vue';
import type { HomeWallet } from '../payments/home-wallet.js';
vi.mock('qrcode', () => ({ default: { toCanvas: vi.fn().mockResolvedValue(undefined) } }));
let app: App | undefined;
let root: HTMLDivElement;
const flush = async () => { for (let i = 0; i < 8; i++) await nextTick(); };
function mount(deposit: HomeWallet['deposit']) {
  root = document.createElement('div');
  document.body.append(root);
  app = createApp(SessionTopup, { rate: 2, interval: 10, deposit });
  app.mount(root);
}
async function click(text: string) {
  const button = [...root.querySelectorAll('button')].find(element => element.textContent?.trim() === text);
  if (!button) throw new Error(`Button not found: ${text}`);
  button.click();
  await flush();
}
afterEach(() => { app?.unmount(); app = undefined; root?.remove(); });

it('prices presets at the session rate and shows the credited amount', async () => {
  const deposit = vi.fn<HomeWallet['deposit']>().mockResolvedValue('paid');
  mount(deposit);
  expect(root.textContent).toContain('120');
  expect(root.textContent).toContain('360');
  expect(root.textContent).toContain('720');
  await click('Get invoice');
  expect(deposit).toHaveBeenCalledWith(120, expect.any(Function), expect.any(AbortSignal));
  expect(root.textContent).toContain('Received 120 S');
});

it.each(['0', '1', '2.5', '10abc'])('rejects invalid or insufficient custom amount %s', async value => {
  const deposit = vi.fn<HomeWallet['deposit']>();
  mount(deposit);
  await click('Custom amount');
  const input = root.querySelector('input')!;
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await flush();
  await click('Get invoice');
  expect(deposit).not.toHaveBeenCalled();
  expect(root.textContent).toContain('Enter at least 2 sats');
});

it('detaches from a pending invoice on unmount without cancelling wallet settlement', async () => {
  let signal: AbortSignal | undefined;
  let finish!: (result: 'paid') => void;
  const deposit: HomeWallet['deposit'] = (_amount, invoice, requestSignal) => {
    signal = requestSignal;
    invoice('lnbcrt-test');
    return new Promise(resolve => { finish = resolve; });
  };
  mount(deposit);
  await click('Get invoice');
  expect(root.textContent).toContain('lnbcrt-test');
  app?.unmount(); app = undefined;
  expect(signal?.aborted).toBe(true);
  finish('paid');
  await flush();
  expect(root.textContent).toBe('');
});
