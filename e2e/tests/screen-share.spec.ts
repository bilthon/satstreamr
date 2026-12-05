import { test, expect } from '../support/fixtures';
import { evidence } from '../support/evidence';

test.use({ launchOptions: { args: [
  '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
  '--auto-select-desktop-capture-source=Entire screen',
] } });

test('the selected screen reaches the session without requesting a camera', async ({ tutor }) => {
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
  await tutor.getByRole('button', { name: 'End stream', exact: true }).click();
});
