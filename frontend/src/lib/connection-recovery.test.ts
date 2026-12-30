import { afterEach, expect, it, vi } from 'vitest';
import { ConnectionRecovery } from './connection-recovery.js';

afterEach(() => vi.useRealTimers());

it('keeps the first deadline across repeated disconnects and partial recovery', async () => {
  vi.useFakeTimers();
  const changed = vi.fn();
  const failed = vi.fn();
  const recovery = new ConnectionRecovery(changed, failed);
  expect(recovery.lost('signaling')).toBe(true);
  const deadline = Date.now() + 30_000;
  await vi.advanceTimersByTimeAsync(20_000);
  recovery.expectPeer();
  recovery.restored('signaling');
  recovery.restored('channel');
  expect(recovery.lost('peer')).toBe(false);
  expect(changed).toHaveBeenCalledExactlyOnceWith({ kind: 'recovering', deadline });
  await vi.advanceTimersByTimeAsync(9_999);
  expect(failed).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(failed).toHaveBeenCalledOnce();
  recovery.restored('peer');
  recovery.lost('signaling');
  expect(changed).toHaveBeenCalledTimes(2);
  expect(changed.mock.calls.at(-1)?.[0].kind).toBe('failed');
});

it('cancels the timeout only after signaling, media and the channel have recovered', async () => {
  vi.useFakeTimers();
  const failed = vi.fn();
  const changed = vi.fn();
  const recovery = new ConnectionRecovery(changed, failed);
  recovery.lost('peer');
  recovery.lost('channel');
  recovery.lost('signaling');
  recovery.restored('peer');
  recovery.restored('signaling');
  await vi.advanceTimersByTimeAsync(29_999);
  recovery.restored('channel');
  expect(changed).toHaveBeenLastCalledWith({ kind: 'connected' });
  await vi.advanceTimersByTimeAsync(30_000);
  expect(failed).not.toHaveBeenCalled();
  recovery.dispose();
});

it('rejects recovery after the deadline even if the browser delayed the timer callback', () => {
  vi.useFakeTimers();
  const changed = vi.fn();
  const failed = vi.fn();
  const recovery = new ConnectionRecovery(changed, failed);
  recovery.lost('signaling');
  vi.setSystemTime(Date.now() + 31_000);
  recovery.restored('signaling');
  expect(failed).toHaveBeenCalledOnce();
  expect(changed.mock.calls.at(-1)?.[0].kind).toBe('failed');
  recovery.dispose();
});

it('does not turn voluntary leave or disposal into a timeout', async () => {
  vi.useFakeTimers();
  const changed = vi.fn();
  const failed = vi.fn();
  const recovery = new ConnectionRecovery(changed, failed);
  recovery.lost('channel');
  recovery.dispose();
  recovery.restored('channel');
  recovery.lost('peer');
  await vi.advanceTimersByTimeAsync(60_000);
  expect(failed).not.toHaveBeenCalled();
  expect(changed).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});
