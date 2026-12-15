import { afterEach, expect, it, vi } from 'vitest';
import { observeVideoDelivery, VIDEO_STALE_MS } from './video-delivery.js';

function harness() {
  vi.useFakeTimers();
  let framesDecoded = 0;
  const track = { kind: 'video', readyState: 'live', muted: false, enabled: true };
  const connection = Object.assign(new EventTarget(), {
    connectionState: 'connected',
    getReceivers: () => [{ track }],
    getStats: vi.fn(async () => new Map([['v', { id: 'v', type: 'inbound-rtp', kind: 'video', framesDecoded }]])),
  });
  const changed = vi.fn();
  // Browser-owned WebRTC objects are represented by their observable fields in this unit test.
  const delivery = observeVideoDelivery(connection as unknown as RTCPeerConnection, changed);
  return { connection, track, changed, delivery, frames: (count: number) => { framesDecoded = count; } };
}

afterEach(() => { vi.useRealTimers(); });

it('waits for decoded video, detects a freeze and resumes only on new frames', async () => {
  const h = harness();
  expect(h.delivery.canPay()).toBe(false);
  h.frames(1);
  await vi.advanceTimersByTimeAsync(500);
  expect(h.delivery.canPay()).toBe(true);
  await vi.advanceTimersByTimeAsync(VIDEO_STALE_MS);
  expect(h.delivery.canPay()).toBe(false);
  expect(h.changed).toHaveBeenLastCalledWith('frozen');
  h.frames(2);
  await vi.advanceTimersByTimeAsync(500);
  expect(h.delivery.canPay()).toBe(true);
  h.delivery.dispose();
  expect(h.delivery.canPay()).toBe(false);
});

it('fails closed immediately for disconnect, muted or ended tracks, and stats failures', async () => {
  const h = harness();
  h.frames(1);
  await vi.advanceTimersByTimeAsync(500);
  expect(h.delivery.canPay()).toBe(true);
  h.connection.connectionState = 'disconnected';
  expect(h.delivery.canPay()).toBe(false);
  h.connection.connectionState = 'connected';
  h.track.muted = true;
  expect(h.delivery.canPay()).toBe(false);
  h.track.muted = false;
  h.track.readyState = 'ended';
  expect(h.delivery.canPay()).toBe(false);
  h.track.readyState = 'live';
  h.connection.getStats.mockRejectedValueOnce(new Error('Stats unavailable'));
  await vi.advanceTimersByTimeAsync(500);
  expect(h.delivery.canPay()).toBe(false);
  h.delivery.dispose();
});

it('does not publish results that arrive after disposal', async () => {
  const h = harness();
  await vi.advanceTimersByTimeAsync(500);
  h.changed.mockClear();
  h.delivery.dispose();
  h.frames(10);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(h.changed).not.toHaveBeenCalled();
});
