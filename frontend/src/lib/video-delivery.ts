export type VideoDeliveryState = 'waiting' | 'live' | 'frozen' | 'disconnected';

// Detection policy, not a grace period for charging after a detected interruption.
export const VIDEO_STALE_MS = 2_000;
const SAMPLE_MS = 500;

export function observeVideoDelivery(
  connection: RTCPeerConnection,
  changed: (state: VideoDeliveryState) => void,
) {
  let disposed = false;
  let sampling = false;
  let lastFrameAt: number | null = null;
  let previousFrames = new Map<string, number>();
  let state: VideoDeliveryState = 'waiting';

  function current(): VideoDeliveryState {
    if (disposed || connection.connectionState !== 'connected') return 'disconnected';
    const tracks = connection.getReceivers().map(receiver => receiver.track).filter(track => track.kind === 'video');
    if (!tracks.some(track => track.readyState === 'live' && !track.muted && track.enabled)) return 'frozen';
    if (lastFrameAt === null) return 'waiting';
    return Date.now() - lastFrameAt < VIDEO_STALE_MS ? 'live' : 'frozen';
  }

  function publish(): VideoDeliveryState {
    const next = current();
    if (next !== state) {
      state = next;
      changed(state);
    }
    return next;
  }

  async function sample(): Promise<void> {
    publish();
    if (sampling || disposed) return;
    sampling = true;
    const sampledAt = Date.now();
    try {
      const report = await connection.getStats();
      if (disposed) return;
      const frames = new Map<string, number>();
      report.forEach((entry: { id: string; type: string; kind?: string; mediaType?: string; framesDecoded?: number }) => {
        if (entry.type !== 'inbound-rtp' || (entry.kind ?? entry.mediaType) !== 'video'
          || typeof entry.framesDecoded !== 'number') return;
        frames.set(entry.id, entry.framesDecoded);
        if (entry.framesDecoded > (previousFrames.get(entry.id) ?? 0)) lastFrameAt = sampledAt;
      });
      previousFrames = frames;
      publish();
    } catch {
      lastFrameAt = null;
      if (!disposed) publish();
    } finally {
      sampling = false;
    }
  }

  connection.addEventListener('connectionstatechange', publish);
  const timer = setInterval(() => { void sample(); }, SAMPLE_MS);
  void sample();
  return {
    canPay: () => !disposed && publish() === 'live',
    dispose() {
      disposed = true;
      clearInterval(timer);
      connection.removeEventListener('connectionstatechange', publish);
    },
  };
}
