import type { PeerConnection } from './peer-connection.js';
import { SignalingClient } from '../signaling-client.js';

/**
 * Wires the shared peer handlers: ICE candidate forwarding, ICE state
 * display, and remote track -> video element binding.
 *
 * The onDataChannel handler is NOT wired here — it's role-specific.
 */
export function wireSharedPeerHandlers(
  peer: PeerConnection,
  getSessionId: () => string | null,
  client: SignalingClient,
  setStatus: (text: string) => void,
  remoteVideoEl: HTMLVideoElement | null,
  onIceState?: (state: RTCIceConnectionState) => void,
  isCurrent: () => boolean = () => true,
): void {
  peer.onIceCandidate((candidate) => {
    if (!isCurrent()) return;
    const sid = getSessionId();
    if (sid === null) return;
    client.send({ type: 'ice_candidate', sessionId: sid, candidate });
  });

  peer.onIceStateChange = (state) => {
    if (!isCurrent()) return;
    setStatus(`ICE connection state: ${state}`);
    onIceState?.(state);
  };

  peer.onTrack = (event) => {
    if (!isCurrent()) return;
    if (remoteVideoEl !== null && event.streams[0] !== undefined) {
      remoteVideoEl.srcObject = event.streams[0];
    }
  };
}
