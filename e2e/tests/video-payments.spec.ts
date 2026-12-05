import { test, expect } from '../support/fixtures';
import { fundViewer, startStream, joinStream } from '../support/session';
import { evidence } from '../support/evidence';

declare global {
  interface Window {
    paymentTestVideoSender: RTCRtpSender | undefined;
    paymentTestVideoTrack: MediaStreamTrack | undefined;
    paymentTestViewerConnection: RTCPeerConnection | undefined;
  }
}

test('viewer stops spending when video frames stop and resumes when frames return', async ({ tutor, viewer }) => {
  test.setTimeout(90_000);
  await tutor.addInitScript(() => {
    const addTrack = RTCPeerConnection.prototype.addTrack;
    RTCPeerConnection.prototype.addTrack = function (track, ...streams) {
      const sender = addTrack.call(this, track, ...streams);
      if (track.kind === 'video') {
        window.paymentTestVideoSender = sender;
        window.paymentTestVideoTrack = track;
      }
      return sender;
    };
  });
  await viewer.addInitScript(() => {
    const setRemote = RTCPeerConnection.prototype.setRemoteDescription;
    RTCPeerConnection.prototype.setRemoteDescription = function (description) {
      window.paymentTestViewerConnection = this;
      return setRemote.call(this, description);
    };
  });
  await fundViewer(viewer, 1000);
  const invite = await startStream(tutor);
  await joinStream(viewer, invite);
  const received = async () => parseInt(await tutor.locator('#sats-received').innerText(), 10);
  const balance = async () => parseInt(await viewer.locator('#budget-display').innerText(), 10);
  await expect.poll(received, { timeout: 20_000 }).toBeGreaterThan(0);
  await expect(viewer.locator('#video-delivery-overlay')).toBeHidden();

  // Remove the actual outgoing video track. Keep the data channel open.
  await tutor.evaluate(async () => {
    if (!window.paymentTestVideoSender) throw new Error('No negotiated video sender');
    await window.paymentTestVideoSender.replaceTrack(null);
  });
  await expect(viewer.locator('#video-delivery-overlay')).toBeVisible();
  await expect(viewer.locator('#dc-status')).toHaveText('payment channel: open');
  const frozenBalance = await balance();
  const frozenReceived = await received();
  // Observe beyond a full 10-second billing interval, not only the pause UI.
  await viewer.waitForTimeout(12_000);
  expect(await balance()).toBe(frozenBalance);
  expect(await received()).toBe(frozenReceived);
  const proof = evidence('video-payments');
  await proof.page(viewer, 'frozen');
  await tutor.evaluate(async () => {
    if (!window.paymentTestVideoSender || !window.paymentTestVideoTrack) throw new Error('Missing capture');
    await window.paymentTestVideoSender.replaceTrack(window.paymentTestVideoTrack);
  });
  await expect(viewer.locator('#video-delivery-overlay')).toBeHidden();
  await expect.poll(received, { timeout: 20_000 }).toBeGreaterThan(frozenReceived);
  expect(await balance()).toBeLessThan(frozenBalance);
  await proof.page(viewer, 'resumed');
  await viewer.evaluate(() => {
    if (!window.paymentTestViewerConnection) throw new Error('No viewer connection');
    window.paymentTestViewerConnection.close();
  });
  await expect(viewer.locator('#dc-status')).toHaveText('payment channel: closed');
  const offlineBalance = await balance();
  await viewer.waitForTimeout(12_000);
  expect(await balance()).toBe(offlineBalance);
  await proof.page(viewer, 'disconnected');
  await proof.text('payments.txt', `Action: RTCRtpSender.replaceTrack(null), leaving payment channel open.\nAfter freeze detection: balance=${frozenBalance}, received=${frozenReceived}.\nUnchanged for 12 seconds.\nWebRTC connection closed: balance stayed at ${offlineBalance} for another 12 seconds.\nAfter restoring the original track: balance=${await balance()}, received=${await received()}.\n`);
  await viewer.getByRole('button', { name: 'Leave', exact: true }).click();
});
