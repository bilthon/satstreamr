# Join a stream

Join a stream lets a person enter a session id on the home page and reach the viewer room, then accept the rate.

## Sub-features

- `join-form` opens the viewer room from a session id.
- `join-accept` confirms the rate and only then starts the paid session.

## How to get to it (user POV)

- On the home page, type the session id into `Session ID` and choose `Join`.
- Or open an invite link that already contains `?session=`.

## Driving it with verify-satstreamr

Preconditions:

- A tutor session was created by the start-streaming journey on a signaling server this run owns.
- The viewer is a second tab on `https://consumer.localhost:5174/app`. The streamer tab stays on `https://producer.localhost:5174/`. It is not port 5173, and it is not a second browser.

- **Join.** On `/app`, paste the streamer's session id (or invite link) into the Join field and choose `Join`. The page becomes `/app/session?session=<id>` and the dialog `Confirm Join` is shown. No payment has been sent yet.
- **Accept.** Choose `Accept & Join`. The payment channel status leaves the idle mark only after this click.
- **Proof.** Save the snapshot before accept to `.verify-evidence/join-stream/confirm.aria.txt` and the snapshot after accept to `.verify-evidence/join-stream/joined.aria.txt`.

## Gotchas

- Accepting on the developer's signaling server, port 8080, joins their live session. That is not this proof.
- The session id has to come from the tutor room on `https://producer.localhost:5174/` during this same run. The viewer's wallet is the one on `consumer.localhost`. Joining from `producer.localhost` spends the tutor's wallet.
- Cancelling the dialog must leave the wallet balance unchanged. A proof that skips the cancel case should say so, not claim the cancel path.
