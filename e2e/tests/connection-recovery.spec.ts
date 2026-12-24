import type { Page } from '@playwright/test';
import { test, expect } from '../support/fixtures';
import { fundViewer, startStream, joinStream } from '../support/session';
import { evidence } from '../support/evidence';

test.use({ trace: 'off' });

declare global {
  interface Window {
    recoverySockets: WebSocket[];
    recoveryPeers: RTCPeerConnection[];
    dropRecoveryAck: boolean;
    recoveryAckAttempts: number;
  }
}

type Fault = { signaling: boolean; negotiation: boolean };
async function instrument(page: Page, fault: Fault) {
  await page.addInitScript(() => {
    window.recoverySockets = [];
    window.recoveryPeers = [];
    window.dropRecoveryAck = false;
    window.recoveryAckAttempts = 0;
    window.WebSocket = class extends WebSocket {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols); window.recoverySockets.push(this);
      }
    };
    window.RTCPeerConnection = class extends RTCPeerConnection {
      constructor(configuration?: RTCConfiguration) {
        super(configuration); window.recoveryPeers.push(this);
      }
    };
    const send = RTCDataChannel.prototype.send;
    RTCDataChannel.prototype.send = function (data: unknown) {
      if (typeof data === 'string') {
        const message: unknown = JSON.parse(data);
        if (message && typeof message === 'object' && 'type' in message && message.type === 'payment_ack') {
          window.recoveryAckAttempts++;
          if (window.dropRecoveryAck) return;
        }
      }
      Reflect.apply(send, this, [data]);
    };
  });
  await page.routeWebSocket('**/ws', socket => {
    if (fault.signaling) { socket.close(); return; }
    const server = socket.connectToServer();
    const blocked = (data: string | Buffer) => {
      if (!fault.negotiation || typeof data !== 'string') return false;
      const message: unknown = JSON.parse(data);
      return message !== null && typeof message === 'object' && 'type' in message
        && ['offer', 'answer', 'ice_candidate'].includes(String(message.type));
    };
    socket.onMessage(data => { if (!blocked(data)) server.send(data); });
    server.onMessage(data => { if (!blocked(data)) socket.send(data); });
  });
}
const closeSockets = (page: Page) => page.evaluate(() => window.recoverySockets.forEach(socket => socket.close()));
const closePeers = (page: Page) => page.evaluate(() => window.recoveryPeers.forEach(peer => peer.close()));
const received = async (page: Page) => parseInt(await page.locator('#sats-received').innerText(), 10);

test('short signaling and WebRTC outages recover automatically without billing the gaps', async ({ tutor, viewer }) => {
  test.setTimeout(90_000);
  const fault = { signaling: false, negotiation: false };
  await instrument(viewer, fault);
  await fundViewer(viewer, 1000);
  await joinStream(viewer, await startStream(tutor));
  await expect.poll(() => received(tutor), { timeout: 20_000 }).toBe(1);
  fault.signaling = true;
  await closeSockets(viewer);
  await expect(viewer.locator('#reconnect-overlay')).toBeVisible();
  const balance = await viewer.locator('#budget-display').innerText();
  await viewer.waitForTimeout(12_000);
  await expect(viewer.locator('#budget-display')).toHaveText(balance);
  fault.signaling = false;
  await expect(viewer.locator('#reconnect-overlay')).toBeHidden({ timeout: 18_000 });
  await expect(viewer.locator('#connection-failed-overlay')).toHaveCount(0);
  await expect.poll(() => received(tutor), { timeout: 15_000 }).toBe(2);
  await expect(viewer.locator('#budget-display')).toHaveText('995 S');
  await evidence('connection-recovery').page(viewer, 'signaling-restored');
  const peers = await viewer.evaluate(() => window.recoveryPeers.length);
  await closePeers(viewer);
  await expect.poll(() => viewer.evaluate(() => window.recoveryPeers.length), { timeout: 20_000 }).toBeGreaterThan(peers);
  await expect.poll(() => viewer.evaluate(() => window.recoveryPeers.some(peer => peer.connectionState === 'connected')), { timeout: 20_000 }).toBe(true);
  await expect(viewer.locator('#reconnect-overlay')).toBeHidden();
  await expect.poll(() => received(tutor), { timeout: 20_000 }).toBe(3);
  await expect(viewer.locator('#budget-display')).toHaveText('993 S');
  await evidence('connection-recovery').page(viewer, 'webrtc-restored');
  await viewer.getByRole('button', { name: 'Leave', exact: true }).click();
});

test('sustained WebRTC failure stops at 30 seconds and Retry settles the saved payment once', async ({ tutor, viewer }) => {
  test.setTimeout(120_000);
  const fault = { signaling: false, negotiation: false };
  await instrument(tutor, fault);
  await instrument(viewer, fault);
  await fundViewer(viewer, 1000);
  await joinStream(viewer, await startStream(tutor));
  await tutor.evaluate(() => { window.dropRecoveryAck = true; });
  await expect.poll(() => tutor.evaluate(() => window.recoveryAckAttempts), { timeout: 20_000 }).toBeGreaterThan(0);
  await expect(viewer.locator('#budget-display')).toHaveText('997 S');
  fault.negotiation = true;
  await closePeers(viewer);
  for (const page of [viewer, tutor]) await expect(page.locator('#reconnect-overlay')).toBeVisible({ timeout: 15_000 });
  for (const page of [viewer, tutor]) await expect(page.locator('#connection-failed-overlay')).toBeVisible({ timeout: 40_000 });
  await expect(viewer.locator('#budget-display')).toHaveText('997 S');
  expect(await received(tutor)).toBe(1);
  for (const page of [viewer, tutor]) {
    expect(await page.locator('#local-video').evaluate((node: HTMLVideoElement) => {
      const stream = node.srcObject;
      return !(stream instanceof MediaStream) || stream.getTracks().every(track => track.readyState === 'ended');
    })).toBe(true);
  }
  const proof = evidence('connection-recovery');
  await proof.page(viewer, 'failed-with-pending-payment');
  fault.negotiation = false;
  await tutor.getByRole('button', { name: 'Retry connection', exact: true }).click();
  await viewer.getByRole('button', { name: 'Retry connection', exact: true }).click();
  for (const page of [tutor, viewer]) {
    await expect(page.locator('#dc-status')).toHaveText('payment channel: open', { timeout: 20_000 });
    await expect(page.locator('#connection-failed-overlay')).toHaveCount(0);
  }
  await expect.poll(() => tutor.evaluate(() => window.recoveryAckAttempts)).toBeGreaterThan(0);
  await expect(viewer.locator('#budget-display')).toHaveText('997 S');
  expect(await received(tutor)).toBe(1);
  await proof.page(viewer, 'retry-restored');
  await proof.text('pending-payment.txt', 'Dropped the first payment ACK, closed the real viewer RTCPeerConnection, and blocked SDP/ICE forwarding while allowing signaling rejoin. Both participants reached connection failure. Retry recovered the same session and confirmed the saved token: balance 997 sats, streamer receipt 1 sat net.\n');
  await viewer.getByRole('button', { name: 'Leave', exact: true }).click();
  await expect(viewer.locator('#summary-sats')).toHaveText('2');
  await expect(tutor.getByRole('dialog', { name: 'Session ended' })).toBeVisible();
  await expect(tutor.locator('#connection-failed-overlay')).toHaveCount(0);
});

test.describe('abandoned payment', () => {
  test('a lost ACK can be checked even after membership expires', async ({ tutor, viewer }) => {
    test.setTimeout(110_000);
    const fault = { signaling: false, negotiation: false };
    await instrument(tutor, fault);
    await instrument(viewer, fault);
    await fundViewer(viewer, 1000);
    await joinStream(viewer, await startStream(tutor));
    await tutor.evaluate(() => { window.dropRecoveryAck = true; });
    await expect.poll(() => tutor.evaluate(() => window.recoveryAckAttempts), { timeout: 20_000 }).toBeGreaterThan(0);
    fault.signaling = true;
    await closeSockets(viewer);
    await closeSockets(tutor);
    await expect(viewer.locator('#connection-failed-overlay')).toBeVisible({ timeout: 40_000 });
    await viewer.waitForTimeout(5_000);
    fault.signaling = false;
    await viewer.locator('#retry-connection-btn').click();
    await expect(viewer.locator('#connection-failed-overlay')).toContainText('membership has expired');
    await viewer.locator('#leave-failed-connection-btn').click();
    await viewer.getByRole('button', { name: 'Check streaming payments' }).click();
    await expect(viewer.locator('#stream-payments')).toContainText('Spent at the mint');
    await expect(viewer.locator('#bar-balance')).toHaveText('997 S');
    await tutor.locator('#leave-failed-connection-btn').click();
    await expect(tutor.locator('#bar-balance')).toHaveText('1 S');
    await expect(tutor.locator('#stream-payments')).toHaveCount(0);
  });
});

test('a sustained signaling outage stops retrying and reports expired membership on manual retry', async ({ tutor, viewer }) => {
  test.setTimeout(100_000);
  const fault = { signaling: false, negotiation: false };
  await instrument(tutor, fault);
  await instrument(viewer, fault);
  await fundViewer(viewer, 1000);
  await joinStream(viewer, await startStream(tutor));
  await expect(viewer.locator('#budget-display')).toHaveText('999 S');
  fault.signaling = true;
  await closeSockets(viewer); await closeSockets(tutor);
  for (const page of [viewer, tutor]) await expect(page.locator('#connection-failed-overlay')).toBeVisible({ timeout: 40_000 });
  const sockets = await viewer.evaluate(() => window.recoverySockets.length);
  await viewer.waitForTimeout(5_000);
  expect(await viewer.evaluate(() => window.recoverySockets.length)).toBe(sockets);
  await expect(viewer.locator('#budget-display')).toHaveText('999 S');
  fault.signaling = false;
  await tutor.getByRole('button', { name: 'Retry connection', exact: true }).click();
  await expect(tutor.locator('#connection-failed-overlay')).toContainText('membership has expired');
  await evidence('connection-recovery').page(tutor, 'membership-expired');
  await viewer.getByRole('button', { name: 'Back to app', exact: true }).click();
  await expect(viewer).toHaveURL('https://consumer.localhost:5174/app');
  await expect(viewer.locator('#bar-balance')).toHaveText('999 S');
});
