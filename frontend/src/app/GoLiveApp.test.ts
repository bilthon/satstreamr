// @vitest-environment jsdom
import { createApp, nextTick, type App } from 'vue';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import GoLiveApp from './GoLiveApp.vue';
import { loadStreamTerms } from '../lib/session-storage.js';

const MINT = 'https://mint.example.com';
let app: App | undefined;
let root: HTMLDivElement;
let startSession: ReturnType<typeof vi.fn>;
let acquireMedia: ReturnType<typeof vi.fn>;
let stopTrack: ReturnType<typeof vi.fn>;

const control = <T extends HTMLElement = HTMLElement>(id: string): T => root.querySelector<T>(`#${id}`)!;
const visible = (id: string): boolean => !control(id).hidden;
const flush = async (): Promise<void> => { for (let i = 0; i < 6; i++) await nextTick(); };
async function click(id: string): Promise<void> { control(id).click(); await flush(); }
async function setRate(value: string): Promise<void> {
  const input = control<HTMLInputElement>('rate');
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await flush();
}
function pressByData(attr: string, value: number): HTMLButtonElement {
  return root.querySelector<HTMLButtonElement>(`[data-${attr}="${value}"]`)!;
}
function mount(): void {
  app = createApp(GoLiveApp, { startSession, mintUrl: MINT, acquireMedia });
  app.mount(root);
}

beforeEach(() => {
  sessionStorage.clear();
  root = document.createElement('div'); document.body.append(root);
  startSession = vi.fn();
  stopTrack = vi.fn();
  acquireMedia = vi.fn().mockResolvedValue({ getTracks: () => [{ stop: stopTrack }] });
});
afterEach(() => { app?.unmount(); app = undefined; root.remove(); });

it('shows the per-minute and per-hour price for the default terms', () => {
  mount();
  expect(control('per-min').textContent).toContain('60'); // 5 sats / 5 s
  expect(control('per-hour').textContent).toContain('3,600');
  expect(control('free-text').textContent).toBe('None'); // free preview defaults to Off
  expect(control('go-mint').textContent).toContain(MINT);
});

it('recomputes the price when the interval changes', async () => {
  mount();
  pressByData('interval', 10).click(); await flush();
  expect(control('per-min').textContent).toContain('30'); // 5 sats / 10 s
  expect(control('per-hour').textContent).toContain('1,800');
});

it('rejects a rate below one sat and does not request media or navigate', async () => {
  mount();
  await setRate('0');
  await click('start');
  expect(visible('rate-err')).toBe(true);
  expect(acquireMedia).not.toHaveBeenCalled();
  expect(startSession).not.toHaveBeenCalled();
});

it('requests the camera, saves the chosen terms, and opens the session', async () => {
  mount();
  await setRate('10');
  pressByData('interval', 30).click(); await flush();
  pressByData('free', 15).click(); await flush();
  await click('start');
  expect(acquireMedia).toHaveBeenCalledWith('camera', true);
  expect(stopTrack).not.toHaveBeenCalled();
  expect(loadStreamTerms()).toEqual({ rateSats: 10, intervalSeconds: 30, freePreviewSeconds: 15 });
  expect(startSession).toHaveBeenCalledWith(await acquireMedia.mock.results[0]!.value, { source: 'camera', microphone: true });
});

it('shows the blocked-camera help on denial and offers screen sharing', async () => {
  acquireMedia.mockRejectedValueOnce(new Error('NotAllowedError'));
  mount();
  await click('start');
  expect(visible('cam-denied')).toBe(true);
  expect(visible('preview')).toBe(false);
  expect(startSession).not.toHaveBeenCalled();

  // Try again dismisses the help.
  await click('cam-retry');
  expect(visible('cam-denied')).toBe(false);

  // Trigger the denial again, then share the screen instead.
  acquireMedia.mockRejectedValueOnce(new Error('NotAllowedError'));
  await click('start');
  await click('cam-screen');
  expect(acquireMedia).toHaveBeenLastCalledWith('screen', true);
  expect(startSession).toHaveBeenCalled();
});

it('toggles the microphone label', async () => {
  mount();
  expect(control('mic').textContent).toContain('Mic on');
  await click('mic');
  expect(control('mic').textContent).toContain('Mic off');
  await click('start');
  expect(acquireMedia).toHaveBeenCalledWith('camera', false);
  expect(startSession).toHaveBeenCalledWith(await acquireMedia.mock.results[0]!.value, { source: 'camera', microphone: false });
});

it.each(['1.5', '5abc', 'Infinity', '9007199254740992'])('rejects invalid rate %s', async value => {
  mount();
  await setRate(value);
  await click('start');
  expect(visible('rate-err')).toBe(true);
  expect(acquireMedia).not.toHaveBeenCalled();
});

it('releases media granted after the setup page unmounts', async () => {
  let resolve!: (stream: { getTracks: () => { stop: typeof stopTrack }[] }) => void;
  acquireMedia.mockReturnValue(new Promise(done => { resolve = done; }));
  mount();
  await click('start');
  app?.unmount(); app = undefined;
  resolve({ getTracks: () => [{ stop: stopTrack }] });
  await flush();
  expect(stopTrack).toHaveBeenCalled();
  expect(startSession).not.toHaveBeenCalled();
});
