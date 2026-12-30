# Redesign implementation status

The goal is to implement the local design reference at `design/reference/SPEC.md` without replacing real payments or video with prototype simulations. The reference directory is excluded from Git in this checkout. The redesign is in progress. The main navigation and paid streaming journey work, but the session-state checklist is not complete.

## Implemented and exercised

| Area | Current behavior | Evidence |
| --- | --- | --- |
| Landing | Marketing page at `/`, role selector, app links, mobile navigation | `e2e/tests/redesign.spec.ts` |
| Routes | `/app`, `/app/live`, `/app/session`, and `/how-it-works` resolve in Vite development and preview | Development routes exercised by Playwright. Production build passes. |
| Old invites | `/?join=` redirects to `/app?join=` and opens terms directly | `e2e/tests/redesign.spec.ts` |
| Wallet | Native modal, Escape, focus containment, deposit, and withdrawal | `redesign.spec.ts`, `deposit.spec.ts`, `withdraw.spec.ts` |
| Join top-up | A Lightning payment returns the viewer to terms with the credited balance | `e2e/tests/redesign.spec.ts` |
| Exhausted balance | Both roles show the funding pause. The streamer disables outgoing tracks, the viewer can top up for 60 seconds, and both end if the deadline expires. A paid top-up prepares chunks and resumes the same stream. | `RoomApp.test.ts`, `e2e/tests/out-of-sats.spec.ts` |
| Session top-up | The side panel accepts Lightning deposits without replacing the video. New chunks are prepared before further debits. Closing the panel does not abandon settlement. | `SessionTopup.test.ts`, `RoomApp.test.ts`, `e2e/tests/session-topup.spec.ts` |
| Go live | Chosen terms create the session. Authorized media transfers in memory without a second camera request. Mic off omits audio. | `redesign.spec.ts`, `screen-share.spec.ts`, `stream.spec.ts` |
| Streamer invite | The code and copyable link stay in the side panel below session earnings, before and after a viewer joins. They do not cover the video. | `RoomApp.test.ts`, `e2e/tests/stream.spec.ts` |
| Paid session | Both browsers receive video, viewer balance decreases, streamer receives payments, and Leave stops media | `e2e/tests/stream.spec.ts` |
| Streaming payment recovery | Pending tokens survive reload. The receiver stores claim outputs before swapping, restores lost mint responses, credits before ACK, and repeats ACK without another credit. Mint outages pause new spending and retry the same payment. A different token for a recorded chunk is rejected. See [scope and limits](payment-recovery.md). | `session-payments.test.ts`, `payment-scheduler.test.ts`, `e2e/tests/payment-recovery.spec.ts` |
| Ended-session payments | The wallet can [check pending transfers](payment-recovery.md#after-a-session-ends) after Leave or expired membership, without issuing another payment. | `stream-reconciliation.spec.ts`, `connection-recovery.spec.ts` |
| Mint-outage video grace | Both roles show a 30-second countdown outside the video. Retries and streamer reload preserve the deadline. Expiry disables outgoing media without closing the payment channel. Confirmation resumes media unless funding is still paused. | `RoomApp.test.ts`, `e2e/tests/payment-recovery.spec.ts` |
| Video payment guard | Before reserving each new payment, the viewer checks signaling, the payment channel, WebRTC connection, active video tracks, and decoded-frame progress. Frozen video pauses new payments and returning frames allow them again. | `video-delivery.test.ts`, `payment-scheduler.test.ts`, `e2e/tests/video-payments.spec.ts` |
| Connection recovery | A detected signaling, ICE, or payment-channel failure starts a fixed 30-second attempt. Recovery requires signaling, media transport, and the payment channel. Timeout stops retries and capture and offers Retry or Back to app. Expired membership is explicit. Pending payments survive Retry. See [behavior and limits](connection-recovery.md). | `connection-recovery.test.ts`, `signaling-client.test.ts`, `RoomApp.test.ts`, `e2e/tests/connection-recovery.spec.ts` |
| Reload | Camera sessions retain the microphone choice. Screen sessions wait for an explicit screen-selection gesture, then resume video and payments without requesting a camera. Invalid membership tokens are rejected. | `rejoin.spec.ts`, `redesign.spec.ts`, `screen-share.spec.ts` |
| Tip sound | Sound plays on a receipt and mute persists | `e2e/tests/tip-sound.spec.ts` |
| History | Empty state and five-at-a-time pagination | `frontend/src/app/HomeApp.test.ts` |

Browser evidence is under `.verify-evidence/`, including mobile and desktop screenshots in `.verify-evidence/redesign/`. The payment tests use the isolated regtest stack, not production funds.

## Remaining work against the spec

- Go live still displays a placeholder rather than a live preview before starting. Permission errors need source-specific copy and a real retry action.
- Peer departure still needs a streamer choice to wait for another viewer or end the stream. Explicit Leave currently ends the session for both roles. Connection recovery now has a terminal failure state after 30 seconds. Streaming payment settlement now recovers from mint outages and lost replies. [Wallet preparation recovery](payment-recovery.md#wallet-preparation) followed the redesign. [Lightning deposits](payment-recovery.md#lightning-deposits) and [withdrawals](payment-recovery.md#lightning-withdrawals) also have recovery paths. Frozen-video feedback and the 60-second exhausted-balance recovery work on both roles.
- Extend interruption coverage to network faults and all recovery states. The video guard currently samples decoded-frame progress every 500 ms and detects a freeze after 2 seconds without progress. This is a detection bound, not instantaneous detection. Already-sent payments may still settle. The browser test removes the outgoing video track while leaving the payment channel open and checks that balances stay unchanged after detection.
- Complete the session side panel, including payment recency, price details, and the ended-state wallet withdrawal action.
- Match ceremony fade timing and sequencing to the spec. The inherited code still starts media alongside the ceremony.
- Complete visual comparison for every state in `states.html`. Current screenshots cover the main pages, wallet, waiting session, and paid session, not every interruption.
- Reconcile the older manual verification recipes with the new wallet controls. The committed Playwright tests use the current UI.

## Verification commands

With the isolated verification stack running:

```sh
cd frontend && VITE_MINT_URL=http://127.0.0.1:13338 npm run build && npm test
cd ../e2e && npm test
```

This checkpoint does not represent a completed redesign or a deployment. Work continues on `feat/ui-redesign`, with `develop` as the intended PR base.
