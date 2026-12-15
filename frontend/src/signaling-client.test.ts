import { afterEach, expect, it, vi } from 'vitest';
import { SignalingClient } from './signaling-client.js';

class Socket extends EventTarget {
  static OPEN = 1;
  static CLOSED = 3;
  static sockets: Socket[] = [];
  readyState = Socket.OPEN;
  send = vi.fn();
  close = vi.fn(() => { this.readyState = Socket.CLOSED; this.dispatchEvent(new Event('close')); });
  constructor(_url: string) { super(); Socket.sockets.push(this); }
  message(value: unknown) { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(value) })); }
}

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); Socket.sockets = []; });

it('ignores every event from a replaced socket and cancels retries on teardown', async () => {
  vi.useFakeTimers();
  vi.stubGlobal('WebSocket', Socket);
  const client = new SignalingClient('ws://test');
  const old = Socket.sockets[0]!;
  const received = vi.fn();
  const disconnected = vi.fn();
  client.onMessage(received);
  client.onDisconnecting(disconnected);
  client.setSessionId('session'); client.setPeerId('slot'); client.setRejoinToken('secret');
  old.readyState = Socket.CLOSED;
  client.reconnect();
  const current = Socket.sockets[1]!;
  old.dispatchEvent(new Event('open'));
  old.message({ type: 'session_ended' });
  old.dispatchEvent(new Event('close'));
  expect(received).not.toHaveBeenCalled();
  expect(disconnected).toHaveBeenCalledTimes(1);
  current.dispatchEvent(new Event('open'));
  expect(JSON.parse(current.send.mock.calls[0]![0])).toEqual({ type: 'rejoin_session', sessionId: 'session', peerId: 'slot', rejoinToken: 'secret' });
  current.close();
  client.disconnect();
  current.message({ type: 'session_rejoined', sessionId: 'session', peerId: 'slot', rejoinToken: 'secret' });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(Socket.sockets).toHaveLength(2);
  expect(received).not.toHaveBeenCalled();
});

it('keeps healthy signaling open during peer recovery so voluntary end is not lost', () => {
  vi.stubGlobal('WebSocket', Socket);
  const client = new SignalingClient('ws://test');
  const socket = Socket.sockets[0]!;
  client.setSessionId('session'); client.setPeerId('slot'); client.setRejoinToken('secret');
  const received = vi.fn();
  client.onMessage(received);
  client.reconnect();
  expect(Socket.sockets).toHaveLength(1);
  expect(socket.close).not.toHaveBeenCalled();
  socket.message({ type: 'session_ended' });
  expect(received).toHaveBeenCalledExactlyOnceWith({ type: 'session_ended' });
  client.reconnect();
  expect(socket.send).toHaveBeenCalledOnce();
  client.disconnect();
});

it('lets the room prepare peer recovery before reporting signaling recovery', () => {
  vi.stubGlobal('WebSocket', Socket);
  const client = new SignalingClient('ws://test');
  const order: string[] = [];
  client.onMessage(() => order.push('room'));
  client.onReconnected(() => order.push('signaling'));
  Socket.sockets[0]!.message({ type: 'session_rejoined', sessionId: 'session', peerId: 'slot', rejoinToken: 'secret' });
  expect(order).toEqual(['room', 'signaling']);
  client.disconnect();
});
