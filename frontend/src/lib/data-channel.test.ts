import { afterEach, expect, it, vi } from 'vitest';
import { DataChannel } from './data-channel.js';

afterEach(() => vi.unstubAllGlobals());

it('accepts mint deadlines and recovery, but rejects malformed mint status messages', () => {
  vi.stubGlobal('window', {});
  const raw = { onmessage: null as ((event: MessageEvent) => void) | null };
  const channel = new DataChannel(raw as unknown as RTCDataChannel);
  const receive = vi.fn();
  channel.onMessage(receive);
  const send = (message: unknown) => raw.onmessage?.(new MessageEvent('message', { data: JSON.stringify(message) }));
  for (const message of [
    { chunkId: -1, deadline: 100 },
    { chunkId: 0.5, deadline: 100 },
    { chunkId: '0', deadline: 100 },
    { chunkId: 0, deadline: '100' },
    { chunkId: 0 },
  ]) send({ type: 'mint_status', ...message });
  expect(receive).not.toHaveBeenCalled();
  send({ type: 'mint_status', chunkId: 0, deadline: 100 });
  send({ type: 'mint_status', chunkId: 0, deadline: null });
  expect(receive.mock.calls).toEqual([
    [{ type: 'mint_status', chunkId: 0, deadline: 100 }],
    [{ type: 'mint_status', chunkId: 0, deadline: null }],
  ]);
});
