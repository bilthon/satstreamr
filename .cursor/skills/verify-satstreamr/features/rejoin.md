# Rejoin a session

Rejoin restores an existing tutor membership after a room reload. The saved peer id alone is not sufficient: the signaling server requires that membership's rejoin token.

## Sub-features

- `tutor-token` rejoins the same slot after a tutor reload by sending the saved membership token; the server answers `session_rejoined`.
- `tutor-reload` restores the room and resumes viewer payments. **Known bug [#84](https://github.com/bilthon/satstreamr/issues/84):** after the reload the viewer never answers the tutor's new offer, the payment channel stays `connecting…` and `#session-display` stays empty. Pre-existing: it fails the same way on `develop` before the token and with signaling `4ca7e01`. The spec marks it `test.fail()`.
- `bad-token` rejects an invalid saved token, clears the saved tutor session and returns to the start screen.

## How to get to it (user POV)

Start Streaming, choose Start Session, invite a funded viewer and accept the rate in the viewer room. Reload the tutor's room tab without closing the viewer.

## Driving it with verify-satstreamr

Preconditions:

- The baseline verification stack passes doctor; its signaling server requires membership tokens (satstreamr-signaling df4123b or later).
- Use fresh isolated tutor and viewer contexts on producer.localhost:5174 and consumer.localhost:5174, respectively. Fund the viewer through the deposit helper.
- The frontend includes PR #81. Keep the same tutor tab: sessionStorage belongs to that tab.

Run from the repository root:

```sh
cd e2e && npx playwright test tests/rejoin.spec.ts --output=../.verify-evidence/rejoin/playwright-output
```

- **Reload.** Start the default-rate session, join the funded viewer and observe a tutor receipt. Read the `streaming_session` row using page.evaluate; record only token presence and length. Reload the tutor. Verify the same session and peer in outgoing `rejoin_session` and incoming `session_rejoined`, a token on the request, the unchanged room URL, the same session id in the UI and no Start Session screen. Observe two increasing tutor receipt totals after reload without rejoining the viewer.
- **Reject.** In a fresh tutor session change only the saved `rejoinToken` to an intentionally wrong value. Reload. Verify the outgoing rejoin attempt, incoming `REJOIN_UNAUTHORIZED`, cleared saved row, and enabled Start Session screen. Do not treat SESSION_NOT_FOUND as equivalent proof.
- **Proof.** Save these under `.verify-evidence/rejoin/`:
  - `reload-before`, `reload-restored`, `reload-after`, `viewer-paid`, `bad-token-before`, `bad-token-after`: each has `.aria.txt` (including URL) and `.png`.
  - `token-rejoined` (`.aria.txt`, `.png`), `token-frames.json`, `token-storage-before.json`, `token-storage-after.json`: the token rejoin, with token values redacted.
  - `reload-frames.json`, `bad-token-frames.json`: ordered WebSocket lifecycle metadata with token values redacted, presence and length only; omit SDP and ICE credentials.
  - `reload-storage-before.json`, `reload-storage-after.json`, `bad-token-storage-before.json`, `bad-token-storage-corrupted.json`, `bad-token-storage-after.json`: saved rows with token values redacted (null when cleared).
  - `payments.json`: session id, both URLs and tutor receipt totals before reload and across resumed payments.
  - `playwright-output/`: runner result and failure traces when applicable. Failure paths may lack proofs for stages not reached; final snapshots, storage and frame logs are captured in finally blocks.

## Gotchas

- Never save the membership token itself to evidence or assertions. Redact storage inside page.evaluate, before returning it to Playwright.
- Tutor room URLs have no session query; an unchanged URL alone does not prove session identity. Check the UI and the signaling session/peer ids too.
- Receipt counters may restart on reload; this flow proves new increasing receipts after reload, not durable historical counters.
- This exercises page reload, not an independent socket-only reconnect, viewer reload, legacy tokenless storage, or SESSION_NOT_FOUND.
- A behavior mismatch is a failed proof, not permission to weaken the assertion. Report its trace path and observed UI.
