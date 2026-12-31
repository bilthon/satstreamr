# Satstreamr — Production Deployment

This guide covers deploying satstreamr on a Linux VPS with nginx serving
the frontend and reverse-proxying the signaling WebSocket server.

## Architecture

```
                        ┌─────────────────────────────┐
                        │          nginx (443)         │
                        │                              │
    browser ──HTTPS───▶ │  /         → static files    │
                        │  /ws       → signaling:8080  │
                        │  /mint     → cashu mint:3338 │
                        └─────────────────────────────┘
```

- **Frontend** — static HTML/JS/CSS built by Vite, served by nginx
- **Signaling server** — Node.js WebSocket server (separate repo: `satstreamr-signaling`)
- **Cashu mint** — Nutshell mint backed by an LND node (can run on the same or a different host)

## Prerequisites

- A Linux server (Ubuntu 22.04+ or Debian 12+ recommended)
- A domain name with DNS pointing to the server (e.g. `satstreamr.example.com`)
- Node.js 20+ and npm
- nginx
- certbot (for Let's Encrypt TLS)
- A running Cashu mint with its URL (e.g. `https://mint.example.com`)

## 1. Build the frontend

Clone the repo and build the static assets. You must choose the Cashu mint:
it holds your users' funds, so there is no default and the build stops without it.

```bash
sudo git clone https://github.com/bilthon/satstreamr.git /opt/satstreamr
cd /opt/satstreamr/frontend
npm ci --include=dev

# Signaling is proxied through nginx at /ws, so only the mint is needed.
VITE_MINT_URL=https://mint.example.com npm run build
```

To avoid typing it on every update, put the variable in `frontend/.env.production.local`,
which Git ignores.

The build prints the mint and signaling URL it used. Check both. Vite also reads
`frontend/.env`, so a development file there can end up in the build.

**Choosing the URL**

- Prefer the mint's own address. Users write it down with their 12 recovery words, and it
  must keep working if your site does not.
- Browsers call the mint directly, so it must allow cross-origin requests. Check with:
  `curl -sI -H 'Origin: https://your-site.example' https://mint.example.com/v1/keysets | grep -i access-control-allow-origin`
- If it does not, build with your own proxy (`https://your-site.example/mint`) and keep the
  `/mint/` location below. Recovery then depends on your domain.
- **Do not change the mint once users hold funds.** Sats belong to the mint that issued them.
  Existing wallets stop working until you build with the previous mint again.
- The mint must support NUT-07 and NUT-09 for recovery. Sat keysets with ids starting with
  `02` are not supported yet.

The built files land in `/opt/satstreamr/frontend/dist/`.

## 2. Deploy the signaling server

The signaling server lives in a separate repository and runs under PM2 as a normal user.

```bash
sudo mkdir -p /opt/satstreamr-signaling && sudo chown "$USER" /opt/satstreamr-signaling
git clone https://github.com/bilthon/satstreamr-signaling.git /opt/satstreamr-signaling
cd /opt/satstreamr-signaling
npm ci --include=dev   # the build needs tsc, which production npm settings omit
npm run build
cp .env.example .env   # then set HOST, PORT, TURN_HOST and TURN_SHARED_SECRET
npm install -g pm2
pm2 start ecosystem.config.js
pm2 startup            # run the sudo command it prints
pm2 save
```

Run exactly one instance. Sessions live in its memory, so a restart ends streams in progress.

**Upgrading from the `signaling/` layout.** Older checkouts ran from `/opt/satstreamr-signaling/signaling`. After pulling, build in the repository root, copy `signaling/.env` there, disable any old systemd unit so it cannot take port 8080 at boot, and recreate the PM2 process:

```bash
sudo systemctl disable --now satstreamr-signaling
pm2 delete satstreamr-signaling && pm2 start ecosystem.config.js && pm2 save
```

Verify it's listening:

```bash
pm2 describe satstreamr-signaling
curl -i --no-buffer \
  --header "Connection: Upgrade" \
  --header "Upgrade: websocket" \
  --header "Sec-WebSocket-Version: 13" \
  --header "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==" \
  http://127.0.0.1:8080/
```

## 3. Configure nginx

Obtain a TLS certificate that covers the apex and `www`. The `www` name has to be on the certificate or browsers fail TLS before nginx can redirect it.

```bash
sudo apt install certbot python3-certbot-nginx
sudo certbot certonly --nginx \
  -d satstreamr.example.com -d www.satstreamr.example.com
```

Create the site config. HTTP and `www` both redirect to the HTTPS apex. Replace `satstreamr.example.com` with the real domain (`satstreamr.com` on the live VPS — see [below](#live-site-satstreamrcom)).

```nginx
# /etc/nginx/sites-available/satstreamr

server {
    listen 80;
    listen [::]:80;
    server_name satstreamr.example.com www.satstreamr.example.com;
    return 301 https://satstreamr.example.com$request_uri;
}

server {
    listen 443 ssl http2;
    listen [::]:443 ssl http2;
    server_name www.satstreamr.example.com;

    ssl_certificate     /etc/letsencrypt/live/satstreamr.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/satstreamr.example.com/privkey.pem;

    return 301 https://satstreamr.example.com$request_uri;
}

server {
    listen 443 ssl http2;
    listen [::]:443 ssl http2;
    server_name satstreamr.example.com;

    ssl_certificate     /etc/letsencrypt/live/satstreamr.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/satstreamr.example.com/privkey.pem;

    # --- Static frontend ---
    root /opt/satstreamr/frontend/dist;
    index index.html;

    location / {
        try_files $uri $uri/ =404;
    }

    # --- Signaling WebSocket (reverse proxy) ---
    location /ws {
        proxy_pass http://127.0.0.1:8080;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_read_timeout 86400s;
        proxy_send_timeout 86400s;
    }

    # --- Cashu mint (reverse proxy) ---
    # Needed only if VITE_MINT_URL points here, or for clients still running 0.4.x.
    # Proxies mint API calls to the remote mint so the browser treats them
    # as same-origin, avoiding CORS issues.
    location /mint/ {
        proxy_pass https://mint.example.com/;
        proxy_set_header Host mint.example.com;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_ssl_server_name on;
    }
}
```

Enable the site and reload:

```bash
sudo ln -s /etc/nginx/sites-available/satstreamr /etc/nginx/sites-enabled/
sudo nginx -t
sudo systemctl reload nginx
```

## 4. Updating

To deploy a new version, pull and rebuild on the server. Do not run `npm audit fix` there: it changes
the lockfile and blocks the next pull. `npm ci` may report issues in development tools; `npm audit --omit=dev`
shows the ones that affect the running service.

```bash
# Frontend
cd /opt/satstreamr/frontend
git pull --ff-only
npm ci --include=dev
VITE_MINT_URL=https://mint.example.com npm run build   # the same mint as before
# nginx serves the dist/ directory — no reload needed.

# Signaling
cd /opt/satstreamr-signaling
git pull --ff-only
npm ci --include=dev
npm run build
pm2 restart satstreamr-signaling
```

### Visit statistics (optional)

Load analytics only on the landing and technical pages, never under `/app`: any script there can read
wallets and recovery phrases. The landing page shares the app's storage, so pin the script with
`integrity`. If your Umami changes, the browser refuses the script until you update the hash.

```bash
echo "sha384-$(curl -s https://umami.example.com/script.js | openssl dgst -sha384 -binary | base64)"
```

Replace `location /` with these blocks:

```nginx
    location = / {
        if ($arg_join) { return 302 /app/?$args; }   # keep old invite links out of the statistics
        try_files /index.html =404;
        sub_filter '</head>' '<script defer src="https://umami.example.com/script.js" data-website-id="WEBSITE_ID" integrity="sha384-HASH" crossorigin="anonymous"></script></head>';
    }
    location = /how-it-works/ {
        try_files /how-it-works/index.html =404;
        sub_filter '</head>' '<script defer src="https://umami.example.com/script.js" data-website-id="WEBSITE_ID" integrity="sha384-HASH" crossorigin="anonymous"></script></head>';
    }
    location / {
        try_files $uri $uri/ =404;
    }
```

The landing page then counts `open-app` clicks. For session statistics see the signaling server's README.
Edit the "What we measure" text in `frontend/src/app/LandingApp.vue` if you measure something else.

## 5. TURN server (optional but recommended)

WebRTC peer connections may fail behind symmetric NATs without a TURN
relay. Install coturn:

```bash
sudo apt install coturn
```

Generate a shared secret and configure:

```bash
TURN_SECRET=$(openssl rand -hex 32)

sudo tee /etc/turnserver.conf > /dev/null <<EOF
listening-port=3478
fingerprint
lt-cred-mech
use-auth-secret
static-auth-secret=$TURN_SECRET
realm=satstreamr.example.com
no-tls
no-dtls
EOF

sudo systemctl enable --now coturn
```

The frontend ICE configuration should include this TURN server. Update
the peer connection setup in the frontend source if needed, or pass
the TURN credentials via the signaling server.

## Live site: satstreamr.com

The public site is nginx on the VPS at `45.32.171.155` (`nginx/1.18.0` on Ubuntu). DNS is at Cloudflare (`noel.ns.cloudflare.com`, `raphaela.ns.cloudflare.com`) and the apex is DNS-only: the origin presents its own certificate (`CN=satstreamr.com`, SAN `DNS:satstreamr.com` only). There is no nginx config in this repo to deploy. `www` has to be fixed on Cloudflare and on that VPS.

`www.satstreamr.com` is currently NXDOMAIN, so `https://www.satstreamr.com` never starts a TLS handshake. Adding the DNS record alone is not enough: the certificate does not list `www`, so HTTPS would then fail with a name mismatch until certbot is re-run.

Do not replace the existing `/ws` or `/mint/` locations. Only add the `www` server and point port 80 at the apex.

1. In Cloudflare DNS, add `www` as DNS only (grey cloud), matching the apex. Do not orange-cloud `www` while the apex stays DNS-only — that would terminate TLS at Cloudflare and can break the WebSocket upgrade on `/ws`.

   | Type | Name | Target | Proxy |
   |---|---|---|---|
   | CNAME | `www` | `satstreamr.com` | DNS only |

   An `A` record for `www` pointing at `45.32.171.155` is equivalent. There is no AAAA record today; add one for `www` only if you also add it for the apex.

2. After `www.satstreamr.com` resolves to the VPS, expand the certificate:

   ```bash
   sudo certbot certonly --nginx --expand \
     -d satstreamr.com -d www.satstreamr.com
   ```

3. Add this beside the existing apex `server` block (the one with `server_name satstreamr.com` that serves `/opt/satstreamr/frontend/dist`). Confirm the cert directory with `sudo certbot certificates` if it is not `satstreamr.com`.

   ```nginx
   server {
       listen 80;
       listen [::]:80;
       server_name satstreamr.com www.satstreamr.com;
       return 301 https://satstreamr.com$request_uri;
   }

   server {
       listen 443 ssl http2;
       listen [::]:443 ssl http2;
       server_name www.satstreamr.com;

       ssl_certificate     /etc/letsencrypt/live/satstreamr.com/fullchain.pem;
       ssl_certificate_key /etc/letsencrypt/live/satstreamr.com/privkey.pem;

       return 301 https://satstreamr.com$request_uri;
   }
   ```

   If port 80 already has a `server` for `satstreamr.com`, add `www.satstreamr.com` to its `server_name` and change the redirect target from `$host` to `satstreamr.com` so HTTP `www` does not bounce to `https://www...`.

4. Test and reload:

   ```bash
   sudo nginx -t && sudo systemctl reload nginx
   curl -sI https://www.satstreamr.com/ | head
   # expect: HTTP/2 301 and location: https://satstreamr.com/
   ```

5. After the frontend in this commit is built and deployed (`npm run build` into the nginx root), submit the site to Google Search Console:

   - Add a Domain property for `satstreamr.com` (covers apex and `www`) or a URL-prefix property for `https://satstreamr.com/`.
   - Verify with the DNS TXT record Google shows. Add that TXT at Cloudflare.
   - Submit `https://satstreamr.com/sitemap.xml`.
   - Inspect `https://satstreamr.com/` and `https://satstreamr.com/how-it-works` once the new build is live.

## Verify

1. Open `https://satstreamr.example.com` in a browser
2. Check the browser console — the signaling WebSocket should connect to `wss://satstreamr.example.com/ws`
3. Deposit sats via Lightning, go live as the streamer, join from another device as viewer
4. Confirm video streams and Cashu micropayments flow correctly
5. `curl -sI https://www.satstreamr.example.com/` returns `301` to `https://satstreamr.example.com/`
6. `https://satstreamr.example.com/robots.txt` links to `sitemap.xml`, and that sitemap lists `/` and `/how-it-works`

## Environment variables reference

| Variable | Set at | Default | Description |
|---|---|---|---|
| `VITE_MINT_URL` | build time | none, **required** | Cashu mint that holds users' funds. See [Build the frontend](#1-build-the-frontend) |
| `VITE_SIGNALING_URL` | build time | `wss://{host}/ws` | Signaling WebSocket URL (override only if not proxied through nginx) |
| `PORT` | runtime (signaling) | `8080` | Signaling server listen port |
