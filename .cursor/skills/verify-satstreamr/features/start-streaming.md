# Start streaming

Start streaming lets a person leave the home page and open a tutor room, then start a session and receive an invite link.

## Sub-features

- `stream-open` navigates from `Start Streaming` to the go-live setup page at `/app/live`.
- `stream-start` creates a session after `Start stream and get link` and shows an invite link on `/app/session`.

## How to get to it (user POV)

- On the home page, choose `Start Streaming`.

## Driving it with verify-satstreamr

Preconditions:

- `bash infra/verify/doctor.sh` prints `doctor: ok`.
- `doctor: ok` includes `signaling=ws://127.0.0.1:18080`. The frontend proxies `/ws` there.
- The browser is the streamer. It starts on `/app`, sets terms on `/app/live`, and lands on `/app/session` with no `session` query.

- **Open go-live.** On `https://producer.localhost:5174/app`, choose `Start streaming`. The address becomes `https://producer.localhost:5174/app/live`. The rate form is visible there.
- **Start the session.** Choose `Start stream and get link`. The address becomes `https://producer.localhost:5174/app/session` and the page shows an invite link whose text contains `/app?join=`.
- **Proof.** Save the snapshot and screenshot to `.verify-evidence/start-streaming/invite.aria.txt` and `.verify-evidence/start-streaming/invite.png`.

## Gotchas

- `frontend/.env` sets `VITE_SIGNALING_URL` for the developer's Vite on port 5173. `frontend.sh` clears that variable and `VITE_LND_CUSTOMER_REST_URL`, and sets `VITE_MINT_URL` to `http://127.0.0.1:13338`, so this page uses `/ws` on its own name and port 5174. A session whose socket is `wss://localhost:5173/ws` is the developer's server.
- The streamer sets the rate on `/app/live`; `/app/session` serves both roles, and a `?session=` query makes it the viewer.
- The go-live terms create the session automatically on `/app/session`. The invite link is the proof that this run's signaling server accepted the session.
