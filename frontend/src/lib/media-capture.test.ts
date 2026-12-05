// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { captureMedia, isMediaSelection } from './media-capture.js';
import { loadSession, saveSession } from './session-storage.js';

afterEach(() => { vi.unstubAllGlobals(); sessionStorage.clear(); });

it.each([null, {}, { source: 'other', microphone: false }, { source: 'screen', microphone: 'false' }])('rejects invalid saved media selection %j', value => {
  expect(isMediaSelection(value)).toBe(false);
  sessionStorage.setItem('streaming_session', JSON.stringify({ mediaSelection: value }));
  expect(loadSession()).toBeNull();
});

it('round-trips source and microphone with the session', () => {
  saveSession({ sessionId: 's', peerId: 'p', role: 'tutor', chunkCount: 0, totalSatsPaid: 0,
    mediaSelection: { source: 'screen', microphone: false } });
  expect(loadSession()?.mediaSelection).toEqual({ source: 'screen', microphone: false });
});

it('requests a camera without audio when the mic is off', async () => {
  const getUserMedia = vi.fn().mockResolvedValue({});
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } });
  await captureMedia({ source: 'camera', microphone: false });
  expect(getUserMedia).toHaveBeenCalledWith({ video: true, audio: false });
});

it('adds microphone audio to screen capture without asking for camera video', async () => {
  const track = { kind: 'audio' };
  const stream = { addTrack: vi.fn(), getTracks: () => [] };
  const getDisplayMedia = vi.fn().mockResolvedValue(stream);
  const getUserMedia = vi.fn().mockResolvedValue({ getAudioTracks: () => [track] });
  vi.stubGlobal('navigator', { mediaDevices: { getDisplayMedia, getUserMedia } });
  expect(await captureMedia({ source: 'screen', microphone: true })).toBe(stream);
  expect(getDisplayMedia).toHaveBeenCalledWith({ video: true });
  expect(getUserMedia).toHaveBeenCalledWith({ audio: true });
  expect(stream.addTrack).toHaveBeenCalledWith(track);
});

it('releases screen capture if microphone permission fails', async () => {
  const stop = vi.fn();
  const getDisplayMedia = vi.fn().mockResolvedValue({ getTracks: () => [{ stop }] });
  const getUserMedia = vi.fn().mockRejectedValue(new Error('Microphone denied'));
  vi.stubGlobal('navigator', { mediaDevices: { getDisplayMedia, getUserMedia } });
  await expect(captureMedia({ source: 'screen', microphone: true })).rejects.toThrow('Microphone denied');
  expect(stop).toHaveBeenCalledOnce();
});
