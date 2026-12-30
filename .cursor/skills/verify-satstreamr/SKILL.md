---
name: verify-satstreamr
description: "Drive the Satstreamr web app against an isolated regtest stack (bitcoind, two LND nodes, a Nutshell mint, and the signaling server) and prove a user-facing flow. Use when a change needs evidence from the real home or room page, a deposit, a stream, or a tip sound, rather than unit tests alone."
---

# Verify Satstreamr

Satstreamr's user surface is the Vite web app. The landing page is `/`; the wallet/home app is `/app`; the go-live setup page is `/app/live`; the session page is `/app/session`. A `?session=` query makes the session page a viewer. Without it, the session page is the streamer (tutor internally). The technical page is `/how-it-works`. Old entry points (`room.html`, `about.html`, `tutor.html`, `viewer.html`) redirect to the new routes.

The regtest network for a verification run is Docker project `satstreamr-verify`. It is not Polar, and it is not `infra/docker-compose.yml`. Polar already publishes LND REST on 8081 and 8082. The developer's Nutshell already listens on 3338, the developer's frontend on 5173, and the developer's signaling server on 8080. This skill never stops those processes.

One verification stack can run at a time. A second `up.sh` against the same ports is refused. Do not point a recipe at Polar or at port 3338, 5173, or 8080 to make a journey pass.

## Launch

From the `satstreamr` repo root:

```bash
bash infra/verify/up.sh
bash infra/verify/frontend.sh
bash infra/verify/doctor.sh
bash infra/verify/browser.sh
```

`browser.sh` opens Chrome on both origins with its own profile under `infra/verify/state/chrome-profile` and `--ignore-certificate-errors-spki-list` pinned to the public key of the certificate `frontend.sh` serves. The browser accepts a certificate signed with that key and nothing else; only `infra/verify/state/basic-ssl` holds it, and the hash is read at each launch because the certificate and key are renewed every 30 days. Extra arguments replace the two URLs, for example `--headless=new --dump-dom https://consumer.localhost:5174/`. `--print-flags` prints the flags for another launcher, such as Playwright's `args`. Without those flags a browser refuses both names with `ERR_CERT_AUTHORITY_INVALID`.

`up.sh` is ready when it prints `VERIFY_READY mint=http://127.0.0.1:13338 signaling=ws://127.0.0.1:18080`. The first run pulls bitcoind, LND, a Python image, and a Node image, installs Nutshell from `infra/requirements-mint.lock.txt`, builds the signaling server from the sibling `satstreamr-signaling` repo, mines regtest blocks, and opens one channel. That can take several minutes. Later runs reuse the Docker volumes until `down.sh`.

`frontend.sh` is ready when it prints `VERIFY_FRONTEND producer=https://producer.localhost:5174/ consumer=https://consumer.localhost:5174/`. Both names resolve to `127.0.0.1`, and one Vite process serves both. They are different origins, so each has its own `localStorage` wallet. The certificate is written under `infra/verify/state/basic-ssl/` and includes both names. Vite serves HTTPS with that self-signed certificate. The process proxies `/mint` to `http://127.0.0.1:13338` and `/ws` to `ws://127.0.0.1:18080`. It sets `VITE_MINT_URL` to `http://127.0.0.1:13338` for both origins, because the app treats different mint URL strings as different mints, and a mint URL on one participant's origin would tie the other to that origin's certificate. The browser allows plain HTTP to loopback from an HTTPS page, and Nutshell answers CORS for any origin. `VITE_SIGNALING_URL` and `VITE_LND_CUSTOMER_REST_URL` stay empty so `frontend/.env` cannot send the page to the developer's Vite or LND. It never reuses the developer's certificate in `frontend/node_modules/.vite/basic-ssl`, which does not name either host. A newly generated key has to be accepted once per name, or trusted, in each browser, including the embedded one.

`doctor.sh` exits 0 only when all five containers are running, `http://127.0.0.1:13338/v1/info` answers, both LND nodes answer `getinfo`, a channel is active, `ws://127.0.0.1:18080` answers a signaling ping with `pong`, both `https://producer.localhost:5174/` and `https://consumer.localhost:5174/` contain `Satstreamr`, and the certificate names both hosts. Run it before driving, and again whenever the page or a payment looks wrong.

There is no database migration. The empty state is a new Docker volume plus an empty browser wallet on each of those two origins. The tutor is `producer.localhost`. The viewer is `consumer.localhost`. A second tab is enough. A second browser profile is not required.

## Doctor

```bash
bash infra/verify/doctor.sh
```

A non-zero exit means this instance is not worth driving. Read the `doctor:` line. Do not switch the recipe to the developer's stack.

## Drive

For deposit, start-streaming plus join-stream, tip-sound and withdraw, run the committed Playwright specs instead of driving by hand. After `doctor.sh` prints `doctor: ok`, run `cd e2e && npm install && npx playwright test` (later runs: `cd e2e && npm test`; one flow: `npx playwright test tests/<flow>.spec.ts`). They drive a headless tutor context on `producer.localhost` and a viewer context on `consumer.localhost` with fake camera and microphone, and write each feature file's proof files under `.verify-evidence/<flow>/`. See `e2e/README.md`. Drive by hand only for a flow without a spec, or when a spec fails and you need to see why.

Read `.cursor/skills/verify-satstreamr/features/README.md`, then the feature file. Drive the tutor on `https://producer.localhost:5174/` and the viewer on `https://consumer.localhost:5174/`. Do not use `https://127.0.0.1:5174/` for a wallet proof. That host is a third origin and its wallet is neither the tutor's nor the viewer's.

Use accessible names and these ids. Do not click by coordinates.

| Handle | Name or id |
|---|---|
| Home balance | `#balance-display` |
| Deposit | button `Deposit`, id `deposit-btn` |
| Amount | textbox `Amount in satoshis`, id `deposit-amount-input` |
| Generate | button `Generate Invoice`, id `deposit-generate-btn` |
| Invoice | `#deposit-invoice-text` |
| Deposit result | `#deposit-status` |
| Start streaming | button `Start Streaming`, id `start-streaming-btn` |
| Join | button `Join`, id `join-btn`, textbox `Session ID` |
| Tip sound | button `Mute tip sound` or `Unmute tip sound`, id `tip-sound-mute`. Menu `Tip sound`, id `tip-sound-choice` |
| Sats received | `#sats-received` |

Pay a deposit invoice only with:

```bash
bash infra/verify/pay-invoice.sh '<bolt11>'
```

The helper rejects any invoice that does not start with `lnbcrt`. It pays from `satstreamr-verify-lnd-customer`.

Signaling for this run is `ws://127.0.0.1:18080`, container `satstreamr-verify-signaling`. The tutor room reaches it through `wss://producer.localhost:5174/ws` and the viewer through `wss://consumer.localhost:5174/ws`. Both proxies land on that same server. Do not borrow port 8080.

## Evidence

Write proof under `.verify-evidence/<feature-id>/` in the repo root. `down.sh` does not delete that directory.

For a UI proof, save the accessible snapshot and a screenshot after the user-visible result, with the page URL on `producer.localhost` or `consumer.localhost` visible in the snapshot. Also save the command that changed money or session state, and a second read of the resulting state. For a deposit, that second read is `#balance-display` after the status says the sats were deposited, plus `curl -fsS http://127.0.0.1:13338/v1/info` to show which mint was live.

A passing unit test is not this proof. A click that only changes a control, without the payment the feature exists to perform, is not proof of that feature.

## Cleanup

```bash
bash infra/verify/down.sh
```

This kills the pid in `infra/verify/state/frontend.pid`, then runs `docker compose -p satstreamr-verify down -v`. It removes `infra/verify/state/`. It does not stop containers whose names do not belong to project `satstreamr-verify`, and it does not remove `.verify-evidence/`.

After the evidence is on disk, clear `localStorage` on `https://producer.localhost:5174/` and `https://consumer.localhost:5174/` only. Never clear storage for port 5173.

Run `down.sh` after a failed launch too, so a broken attempt does not keep the verification ports.

## Helpers

| Script | What it does |
|---|---|
| `bash infra/verify/up.sh` | Starts bitcoind, both LND nodes, the channel, Nutshell on port 13338, and signaling on port 18080 |
| `bash infra/verify/bootstrap.sh` | Re-runs funding and channel open. `up.sh` calls it |
| `bash infra/verify/frontend.sh` | Starts Vite on port 5174, or reports the pid already recorded |
| `bash infra/verify/doctor.sh` | Read-only health check |
| `bash infra/verify/pay-invoice.sh <lnbcrt...>` | Pays one regtest invoice from the customer node |
| `bash infra/verify/down.sh` | Stops this stack and keeps `.verify-evidence/` |
