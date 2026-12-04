import { type Page } from '@playwright/test';
import { test, expect } from '../support/fixtures';
import { evidence } from '../support/evidence';
import { fundViewer, startStream, joinStream } from '../support/session';

type Playback = {
  phase: string;
  src: string;
  at: string;
  receivedBeforeRender: string | null;
  result: string;
};
declare global {
  interface Window {
    tipPlayback: Playback[];
    tipPhase: string;
  }
}

// Keep the harness's fake camera/microphone and permit real native audio playback.
test.use({ launchOptions: { args: [
  '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
  '--autoplay-policy=no-user-gesture-required',
] } });

async function received(page: Page) {
  // Ignore the transient +N S receipt animation after the leading total.
  return parseInt(await page.locator('#sats-received').innerText(), 10);
}
async function playback(page: Page, phase: string) {
  return page.evaluate(phase => window.tipPlayback.filter(entry => entry.phase === phase), phase);
}

test('Coin plays on a tutor credit; Off silences the next credit and remembers Coin', async ({ tutor, viewer }) => {
  const proof = evidence('tip-sound');
  // Observe, never stub: native play must resolve, not merely request an asset.
  // Separate phases prevent preview/unmute playback from proving a paid receipt.
  await tutor.addInitScript(() => {
    window.tipPlayback = [];
    window.tipPhase = 'preview';
    const nativePlay = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      if (!(this instanceof HTMLAudioElement)) return nativePlay.call(this);
      const entry: Playback = {
        phase: window.tipPhase, src: this.currentSrc || this.src,
        at: new Date().toISOString(),
        receivedBeforeRender: document.querySelector('#sats-received')?.textContent ?? null,
        result: 'pending',
      };
      window.tipPlayback.push(entry);
      try {
        const result = nativePlay.call(this);
        void result.then(() => { entry.result = 'playing'; }, error => {
          entry.result = `rejected: ${String(error)}`;
        });
        return result;
      } catch (error) {
        entry.result = `threw: ${String(error)}`;
        throw error;
      }
    };
  });
  const { invoice, payment } = await fundViewer(viewer, 1000);
  await proof.text('pay-command.txt', `bash infra/verify/pay-invoice.sh '${invoice}'\n`);
  await proof.text('pay.txt', payment);
  const invite = await startStream(tutor);
  const choice = tutor.getByRole('combobox', { name: 'Tip sound', exact: true });
  await expect(choice).toHaveValue('sats-zap');
  await expect(choice.locator('option')).toHaveText(['Zap', 'Coin', 'Sparkle', 'Cash register', 'Off']);
  await choice.selectOption({ label: 'Coin' });
  await expect(choice).toHaveValue('sats-coin');
  await expect(tutor.getByRole('button', { name: 'Mute tip sound', exact: true })).toBeVisible();
  await expect.poll(() => playback(tutor, 'preview')).toMatchObject([
    { src: expect.stringContaining('sats-coin.mp3'), result: 'playing' },
  ]);
  await tutor.getByRole('button', { name: 'Mute tip sound', exact: true }).click();
  await expect(choice).toHaveValue('off');
  await expect(tutor.getByRole('button', { name: 'Unmute tip sound', exact: true })).toHaveAttribute('aria-pressed', 'true');
  expect(await playback(tutor, 'preview')).toHaveLength(1);
  await tutor.getByRole('button', { name: 'Unmute tip sound', exact: true }).click();
  await expect(choice).toHaveValue('sats-coin');
  await expect.poll(() => playback(tutor, 'preview')).toMatchObject([
    { result: 'playing' }, { src: expect.stringContaining('sats-coin.mp3'), result: 'playing' },
  ]);

  await joinStream(viewer, invite);
  await expect(viewer.locator('#tip-sound-mute')).toHaveCount(0);
  await expect(viewer.locator('#tip-sound-choice')).toHaveCount(0);
  await expect(tutor.locator('#sats-received')).toHaveText('0');
  const before = await received(tutor);
  await tutor.evaluate(() => { window.tipPhase = 'paid'; });
  await proof.page(tutor, 'before');
  await expect.poll(() => received(tutor), { timeout: 20_000 }).toBeGreaterThan(before);
  const paid = await received(tutor);
  await expect.poll(() => playback(tutor, 'paid')).toMatchObject([
    { src: expect.stringContaining('sats-coin.mp3'), result: 'playing' },
  ]);
  await proof.page(tutor, 'paid');

  await tutor.evaluate(() => { window.tipPhase = 'off'; });
  await choice.selectOption({ label: 'Off' });
  await expect(choice).toHaveValue('off');
  await expect(tutor.getByRole('button', { name: 'Unmute tip sound', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => received(tutor), { timeout: 20_000 }).toBeGreaterThan(paid);
  const mutedPaid = await received(tutor);
  // Observe beyond the receipt render as well, catching deferred audio calls.
  await tutor.waitForTimeout(1000);
  expect(await playback(tutor, 'off')).toEqual([]);
  await proof.page(tutor, 'off-paid');
  await tutor.evaluate(() => { window.tipPhase = 'restore'; });
  await tutor.getByRole('button', { name: 'Unmute tip sound', exact: true }).click();
  await expect(choice).toHaveValue('sats-coin');
  await expect.poll(() => playback(tutor, 'restore')).toMatchObject([
    { src: expect.stringContaining('sats-coin.mp3'), result: 'playing' },
  ]);
  await viewer.getByRole('button', { name: 'Leave Session', exact: true }).click();
  await expect(tutor.getByRole('dialog', { name: 'Session ended' })).toBeVisible();
  await expect(tutor.locator('#summary-sats')).toHaveText(String(mutedPaid));
  await proof.text('playback.txt', `Tutor URL: ${tutor.url()}\nViewer URL: ${viewer.url()}\nNative HTMLMediaElement.play trace (not mocked); playing means the native promise resolved.\nBefore: ${before}; Coin credit: ${paid}; Off credit: ${mutedPaid}.\nOff phase: zero audio play calls through the next credited payment plus one second.\n${JSON.stringify(await tutor.evaluate(() => window.tipPlayback), null, 2)}\n`);
  await proof.text('actions.txt', `Start Streaming; Start Session; invite ${invite}\nInitial Zap; choose Coin (one preview); speaker mute -> Off; speaker unmute -> Coin.\nViewer joins and accepts default rate on verification signaling ws://127.0.0.1:18080.\nWait for Coin credit; select Off; wait for silent credit; unmute restores Coin; Leave Session.\nSecond UI reads: before=${before}, paid=${paid}, off-paid=${mutedPaid}, summary=${await tutor.locator('#summary-sats').innerText()}.\n`);
});
