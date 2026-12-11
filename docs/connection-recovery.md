# Connection recovery

A detected connection loss gets one 30-second recovery attempt. New streaming debits stop during recovery. If the attempt fails, both roles offer **Retry connection** and **Back to app** instead of retrying indefinitely. A payment already sent remains in the wallet journal.

## Recovery conditions

`ConnectionRecovery` tracks signaling, the current peer, and the payment channel separately. Repeated failures do not extend the original deadline. Recovery finishes only when all required links are restored. Returning signaling alone does not establish that media or payments work.

| Event | Behavior |
| --- | --- |
| Unexpected WebSocket close | Existing signaling backoff retries within the room's fixed recovery window. |
| ICE disconnected, failed, or closed | Start recovery and request membership rejoin to renegotiate the peer. |
| Payment channel closes | Start recovery and request rejoin. The viewer stops the old payment scheduler. |
| Signaling is still open | Send the rejoin request over that socket instead of closing it. This preserves queued session-end notifications. |
| Peer replacement | Ignore the old peer's channel, ICE, and track callbacks. Ignore an offer that finishes after its peer was replaced. |
| Deadline expires | Stop automatic signaling retries, media capture, and payment scheduling. Late transport events cannot clear failure. |
| Explicit Leave | Send the session-end request, cancel recovery, release connections, and show the existing session summary. |

The deadline starts at local fault detection, not at the physical network interruption. ICE detection and browser timer throttling can add latency. A recovery event received after the deadline is rejected even if the browser delayed the timeout callback.

## Manual actions

**Retry connection** navigates to a fresh room instance. The old instance is disposed, and the wallet journal retains payment progress. Existing camera and screen recovery rules still apply. A pending token can settle before video returns, but a new debit requires a working connection and video.

**Back to app** clears the saved room membership and returns to `/app`. It does not clear the wallet journal or refund an unresolved payment. Reconciliation of abandoned payments still has the limits described in [Streaming payment recovery](payment-recovery.md).

The signaling server currently keeps disconnected membership for 30 seconds. This frontend change does not extend that server policy. A manual retry can therefore receive `SESSION_NOT_FOUND`, `PEER_NOT_FOUND`, or `REJOIN_UNAUTHORIZED`. The room then explains that membership could not be restored and offers only **Back to app**. It does not silently create a new stream.

The failure action receives keyboard focus. Healthy controls such as Start session and Leave are hidden in the failed state.

## Verification

- `connection-recovery.test.ts` checks the fixed deadline, partial recovery, delayed timer callbacks, and disposal.
- `signaling-client.test.ts` checks socket replacement, stale events, teardown, and rejoin over healthy signaling.
- `RoomApp.test.ts` checks both roles' failure states, action focus, navigation, stale peer events, payment guards, and voluntary Leave.
- `e2e/tests/connection-recovery.spec.ts` closes real WebSockets and peer connections against the isolated regtest stack. Its fault controls reject reconnect sockets or drop SDP and ICE messages while permitting signaling rejoin.

Browser scenarios cover automatic signaling and WebRTC recovery, sustained failure, expired membership, returning to the app, and manual recovery with a lost payment ACK. The latter checks that the same pending token is confirmed once after Retry. Evidence is under `.verify-evidence/connection-recovery/`.
