#!/usr/bin/env bash
# Start an isolated regtest stack for verification. Does not touch Polar or the
# developer's mint on port 3338.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
COMPOSE=(docker compose -p satstreamr-verify -f "$SCRIPT_DIR/docker-compose.yml")
STATE="$SCRIPT_DIR/state"

port_owner() {
  local port="$1"
  docker ps --format '{{.Names}} {{.Ports}}' | awk -v port=":$port->" 'index($0, port) { print $1; exit }'
}

assert_port() {
  local port="$1"
  local owner
  owner="$(port_owner "$port" || true)"
  if [[ -z "$owner" ]]; then
    if lsof -nP -iTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
      echo "port $port is already in use by a process this stack does not own" >&2
      exit 1
    fi
    return
  fi
  case "$owner" in
    satstreamr-verify-*) ;;
    *)
      echo "port $port is published by $owner, not the verification stack" >&2
      exit 1
      ;;
  esac
}

SIGNALING="$(cd "$SCRIPT_DIR/../../.." && pwd)/satstreamr-signaling"
if [[ ! -f "$SIGNALING/package.json" || ! -d "$SIGNALING/src" ]]; then
  echo "signaling repo not found at $SIGNALING" >&2
  exit 1
fi

for port in 18446 18081 18082 13338 18080; do
  assert_port "$port"
done

mkdir -p "$STATE/creds"
if [[ ! -f "$STATE/password.txt" ]]; then
  printf '%s\n' 'satstreamr-verify' > "$STATE/password.txt"
fi
chmod 600 "$STATE/password.txt"
# Compose reads this file for every command, including the LND-only start.
if [[ ! -f "$STATE/mint.env" ]]; then
  printf '%s\n' 'MINT_LISTEN_HOST=0.0.0.0' > "$STATE/mint.env"
fi

echo "[verify] building the signaling server"
stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT
cp "$SIGNALING/package.json" "$SIGNALING/package-lock.json" "$SIGNALING/tsconfig.json" "$stage/"
cp -R "$SIGNALING/src" "$stage/src"
docker build -f "$SCRIPT_DIR/Dockerfile.signaling" -t satstreamr-verify-signaling "$stage"
rm -rf "$stage"
trap - EXIT

echo "[verify] starting bitcoind, both LND nodes, and signaling"
"${COMPOSE[@]}" up -d bitcoind lnd-mint lnd-customer signaling

bash "$SCRIPT_DIR/bootstrap.sh"

if [[ ! -f "$STATE/mint.key" ]]; then
  openssl rand -hex 32 > "$STATE/mint.key"
fi
MACAROON_HEX="$(xxd -p -c 1000 "$STATE/creds/admin.macaroon" | tr -d '\n')"
cat > "$STATE/mint.env" <<EOF
MINT_BACKEND_BOLT11_SAT=LndRestWallet
MINT_LISTEN_HOST=0.0.0.0
MINT_LISTEN_PORT=3338
MINT_URL=http://127.0.0.1:13338
MINT_PRIVATE_KEY=$(cat "$STATE/mint.key")
CASHU_DIR=/cashu
MINT_LND_REST_ENDPOINT=https://lnd-mint:8080
MINT_LND_REST_CERT=/creds/tls.cert
MINT_LND_REST_MACAROON=${MACAROON_HEX}
EOF
chmod 600 "$STATE/mint.env"

echo "[verify] building and starting the Nutshell mint"
"${COMPOSE[@]}" up -d --build mint

echo "[verify] waiting for mint /v1/info"
for _ in $(seq 1 60); do
  if curl -fsS http://127.0.0.1:13338/v1/info >/dev/null; then
    break
  fi
  sleep 2
done
curl -fsS http://127.0.0.1:13338/v1/info >/dev/null || {
  echo "mint did not answer on http://127.0.0.1:13338/v1/info" >&2
  docker logs satstreamr-verify-mint >&2 || true
  exit 1
}

echo "[verify] waiting for signaling pong"
for _ in $(seq 1 30); do
  if python3 "$SCRIPT_DIR/check-signaling.py" >/dev/null 2>&1; then
    echo "VERIFY_READY mint=http://127.0.0.1:13338 signaling=ws://127.0.0.1:18080"
    exit 0
  fi
  sleep 1
done
echo "signaling did not pong on ws://127.0.0.1:18080" >&2
docker logs satstreamr-verify-signaling >&2 || true
exit 1
