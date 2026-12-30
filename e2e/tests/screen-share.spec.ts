import { test, expect } from '../support/fixtures';
import { evidence } from '../support/evidence';
import { fundViewer, joinStream } from '../support/session';

test.use({ launchOptions: { args: [
  '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
  '--auto-select-desktop-capture-source=Entire screen',
] } });

test('the selected screen reaches the session without requesting a camera', async ({ tutor, viewer }) => {
  await fundViewer(viewer, 1000);
  await tutor.getByRole('button', { name: 'Start streaming', exact: true }).click();
  await tutor.evaluate(() => {
    const native = navigator.mediaDevices.getDisplayMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getDisplayMedia = async constraints => {
      const stream = await native(constraints);
      document.documentElement.dataset.screenId = stream.id;
      return stream;
    };
    const camera = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = constraints => {
      if (constraints?.video) document.documentElement.dataset.cameraRequested = 'true';
      return camera(constraints);
    };
  });
  await tutor.getByRole('button', { name: 'Screen', exact: true }).click();
  await tutor.getByRole('button', { name: 'Mic on', exact: true }).click();
  await tutor.getByRole('button', { name: 'Start stream and get link', exact: true }).click();
  await expect(tutor.locator('#invite-url')).toBeVisible();
  expect(await tutor.locator('#local-video').evaluate((video: HTMLVideoElement) => {
    const stream = video.srcObject;
    return stream instanceof MediaStream && stream.id === document.documentElement.dataset.screenId
      && stream.getVideoTracks().some(track => track.readyState === 'live')
      && !document.documentElement.dataset.cameraRequested;
  })).toBe(true);
  await evidence('redesign').page(tutor, 'screen-selected');
  const invite = await tutor.locator('#invite-url').innerText();
  await joinStream(viewer, invite);
  await expect.poll(async () => parseInt(await tutor.locator('#sats-received').innerText(), 10)).toBeGreaterThan(0);
  await tutor.addInitScript(() => {
    const camera = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = constraints => {
      document.documentElement.dataset.userMediaRequested = 'true';
      return camera(constraints);
    };
  });
  await tutor.reload();
  await expect(tutor.getByRole('button', { name: 'Choose screen', exact: true })).toBeVisible();
  expect(await tutor.evaluate(() => document.documentElement.dataset.userMediaRequested)).toBeUndefined();
  await tutor.getByRole('button', { name: 'Choose screen', exact: true }).click();
  await expect(tutor.locator('#media-recovery')).toBeHidden();
  await expect(tutor.locator('#dc-status')).toHaveText('payment channel: open');
  expect(await tutor.locator('#local-video').evaluate((video: HTMLVideoElement) => {
    const stream = video.srcObject;
    return stream instanceof MediaStream && stream.getVideoTracks()[0]?.getSettings().displaySurface !== undefined
      && stream.getAudioTracks().length === 0 && !document.documentElement.dataset.userMediaRequested;
  })).toBe(true);
  await expect.poll(async () => parseInt(await tutor.locator('#sats-received').innerText(), 10), { timeout: 20_000 }).toBeGreaterThan(0);
  await evidence('redesign').page(tutor, 'screen-restored');
  await tutor.getByRole('button', { name: 'End stream', exact: true }).click();
});
