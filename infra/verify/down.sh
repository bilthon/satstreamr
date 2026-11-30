#!/usr/bin/env bash
# Stop only the verification stack this directory started. Evidence under
# .verify-evidence/ is left in place.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PID_FILE="$SCRIPT_DIR/state/frontend.pid"

if [[ -f "$PID_FILE" ]]; then
  pid="$(cat "$PID_FILE")"
  if kill -0 "$pid" 2>/dev/null; then
    kill "$pid"
    for _ in $(seq 1 20); do
      kill -0 "$pid" 2>/dev/null || break
      sleep 0.25
    done
    kill -9 "$pid" 2>/dev/null || true
  fi
fi

# Compose loads this env file for every command, including down.
mkdir -p "$SCRIPT_DIR/state"
if [[ ! -f "$SCRIPT_DIR/state/mint.env" ]]; then
  printf '%s\n' 'MINT_LISTEN_HOST=0.0.0.0' > "$SCRIPT_DIR/state/mint.env"
fi
docker compose -p satstreamr-verify -f "$SCRIPT_DIR/docker-compose.yml" down -v --remove-orphans
rm -rf "$SCRIPT_DIR/state"
echo "[verify] stack stopped"
