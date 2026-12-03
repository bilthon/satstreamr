# Start streaming

Start streaming lets a person leave the home page and open a tutor room, then start a session and receive an invite link.

## Sub-features

- `stream-open` navigates from `Start Streaming` to the room without a `session` query.
- `stream-start` creates a session after `Start Session` and shows an invite link.

## How to get to it (user POV)

- On the home page, choose `Start Streaming`.

## Driving it with verify-satstreamr

Preconditions:

- `bash infra/verify/doctor.sh` prints `doctor: ok`.
- `doctor: ok` includes `signaling=ws://127.0.0.1:18080`. The frontend proxies `/ws` there.
- The browser is the tutor, so the room URL has no `session` query.

- **Open the room.** On `https://producer.localhost:5174/`, choose `Start Streaming`. The address is `https://producer.localhost:5174/room.html` with no `session` parameter. The rate form is visible.
- **Start the session.** Choose `Start Session`. The page shows an invite link whose text contains `/room.html?session=`.
- **Proof.** Save the snapshot and screenshot to `.verify-evidence/start-streaming/invite.aria.txt` and `.verify-evidence/start-streaming/invite.png`.

## Gotchas

- `frontend/.env` sets `VITE_SIGNALING_URL` for the developer's Vite on port 5173. `frontend.sh` clears that variable and `VITE_LND_CUSTOMER_REST_URL`, and sets `VITE_MINT_URL` to `http://127.0.0.1:13338`, so this page uses `/ws` on its own name and port 5174. A room whose socket is `wss://localhost:5173/ws` is the developer's server.
- The tutor and the viewer are the same `room.html`. The query string is the role.
- `Start Session` creates the invite before the camera starts. The invite link is the proof that this run's signaling server accepted the session.
