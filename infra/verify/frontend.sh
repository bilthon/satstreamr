#!/usr/bin/env bash
# Start a verification frontend on https://127.0.0.1:5174. Leaves port 5173 alone.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
STATE="$SCRIPT_DIR/state"
PID_FILE="$STATE/frontend.pid"
LOG="$STATE/frontend.log"

mkdir -p "$STATE"
TRUSTED_CERT="$ROOT/frontend/node_modules/.vite/basic-ssl"
if [[ -f "$TRUSTED_CERT/_cert.pem" ]]; then
  CERT_DIR="$TRUSTED_CERT"
else
  CERT_DIR="$STATE/basic-ssl"
fi
if [[ -f "$PID_FILE" ]] && kill -0 "$(cat "$PID_FILE")" 2>/dev/null; then
  echo "[verify] frontend already running (pid $(cat "$PID_FILE"))"
else
  pid="$(python3 - "$ROOT/frontend" "$LOG" "$CERT_DIR" <<'PY'
import os, sys
frontend, log_path, cert_dir = sys.argv[1], sys.argv[2], sys.argv[3]
pid = os.fork()
if pid > 0:
    print(pid)
    raise SystemExit(0)
os.setsid()
os.chdir(frontend)
log = open(log_path, "ab", buffering=0)
os.dup2(log.fileno(), 1)
os.dup2(log.fileno(), 2)
env = os.environ.copy()
env["SATSTREAMR_MINT_PROXY"] = "http://127.0.0.1:13338"
env["SATSTREAMR_LND_CUSTOMER_PROXY"] = "https://127.0.0.1:18082"
env["SATSTREAMR_SIGNALING_PROXY"] = "ws://127.0.0.1:18080"
# frontend/.env is for the developer's Vite. An empty value wins over that
# file, and the page then uses the same-origin /ws, /mint, and /lnd-customer proxies.
env["VITE_SIGNALING_URL"] = ""
env["VITE_MINT_URL"] = "https://producer.localhost:5174/mint"
env["VITE_LND_CUSTOMER_REST_URL"] = ""
env["SATSTREAMR_SSL_CERT_DIR"] = cert_dir
vite = os.path.join(frontend, "node_modules", ".bin", "vite")
os.execve(vite, [vite, "--host", "127.0.0.1", "--port", "5174", "--strictPort"], env)
PY
)"
  echo "$pid" > "$PID_FILE"
  echo "[verify] frontend pid $pid, log $LOG"
fi

for _ in $(seq 1 30); do
  if curl -kfsS https://producer.localhost:5174/ >/dev/null 2>&1 \
    && curl -kfsS https://consumer.localhost:5174/ >/dev/null 2>&1; then
    echo "VERIFY_FRONTEND producer=https://producer.localhost:5174/ consumer=https://consumer.localhost:5174/"
    exit 0
  fi
  sleep 1
done
echo "frontend did not answer on producer.localhost and consumer.localhost port 5174" >&2
cat "$LOG" >&2 || true
exit 1
