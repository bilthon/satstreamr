#!/usr/bin/env bash
# Read-only check. Exit 0 only when this verification instance is worth driving.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
fail() { echo "doctor: $*" >&2; exit 1; }

docker info >/dev/null 2>&1 || fail "docker is not available"

for name in satstreamr-verify-bitcoind satstreamr-verify-lnd-mint satstreamr-verify-lnd-customer satstreamr-verify-mint satstreamr-verify-signaling; do
  state="$(docker inspect -f '{{.State.Status}}' "$name" 2>/dev/null || true)"
  [[ "$state" == "running" ]] || fail "$name is $state"
done

info="$(curl -fsS http://127.0.0.1:13338/v1/info)" || fail "mint /v1/info failed"
python3 -c 'import json,sys; data=json.load(sys.stdin); assert data.get("name") or data.get("version") or data.get("pubkey")' <<<"$info" \
  || fail "mint /v1/info was not a Nutshell info document"

docker exec satstreamr-verify-lnd-mint lncli --network=regtest getinfo >/dev/null || fail "lnd-mint getinfo failed"
docker exec satstreamr-verify-lnd-customer lncli --network=regtest getinfo >/dev/null || fail "lnd-customer getinfo failed"
active="$(docker exec satstreamr-verify-lnd-mint lncli --network=regtest listchannels | python3 -c "import sys,json; print(any(c.get('active') for c in json.load(sys.stdin).get('channels',[])))")"
[[ "$active" == "True" ]] || fail "no active channel from lnd-mint"

pid_file="$SCRIPT_DIR/state/frontend.pid"
[[ -f "$pid_file" ]] || fail "frontend pid file is missing"
kill -0 "$(cat "$pid_file")" 2>/dev/null || fail "frontend pid $(cat "$pid_file") is not running"
curl -kfsS https://producer.localhost:5174/ | grep -q 'Satstreamr' || fail "https://producer.localhost:5174/ did not serve Satstreamr"
curl -kfsS https://consumer.localhost:5174/ | grep -q 'Satstreamr' || fail "https://consumer.localhost:5174/ did not serve Satstreamr"
san="$(openssl s_client -connect 127.0.0.1:5174 -servername producer.localhost </dev/null 2>/dev/null | openssl x509 -noout -ext subjectAltName 2>/dev/null || true)"
for host in producer.localhost consumer.localhost; do
  tr ',' '\n' <<<"$san" | sed 's/^[[:space:]]*//;s/[[:space:]]*$//' | grep -qxF "DNS:$host" || fail "frontend certificate does not name $host; restart frontend.sh so it writes infra/verify/state/basic-ssl"
done
python3 "$SCRIPT_DIR/check-signaling.py" || fail "signaling on ws://127.0.0.1:18080 did not pong"
python3 - <<'PY' || fail "verification frontend is still using VITE_SIGNALING_URL from frontend/.env"
import json, ssl, urllib.request
ctx = ssl._create_unverified_context()
with urllib.request.urlopen("https://producer.localhost:5174/src/lib/signaling-url.ts", context=ctx, timeout=5) as response:
    text = response.read().decode()
start = text.find("import.meta.env = ")
blob = text[start:].split(";", 1)[0].removeprefix("import.meta.env = ")
url = json.loads(blob).get("VITE_SIGNALING_URL") or ""
if url:
    raise SystemExit(1)
PY

echo "doctor: ok mint=http://127.0.0.1:13338 signaling=ws://127.0.0.1:18080 producer=https://producer.localhost:5174/ consumer=https://consumer.localhost:5174/"
