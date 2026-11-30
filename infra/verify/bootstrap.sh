#!/usr/bin/env bash
# Idempotent funding and channel open for the verification LND nodes.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BITCOIN_CLI=(docker exec satstreamr-verify-bitcoind bitcoin-cli -regtest -rpcuser=regtest -rpcpassword=regtest)
LND_MINT=(docker exec satstreamr-verify-lnd-mint lncli --network=regtest)
LND_CUSTOMER=(docker exec satstreamr-verify-lnd-customer lncli --network=regtest)
CREDS="$SCRIPT_DIR/state/creds"

wait_for() {
  local label="$1"
  shift
  echo "[verify] waiting for $label"
  for _ in $(seq 1 90); do
    if "$@" >/dev/null 2>&1; then
      echo "[verify] $label ready"
      return 0
    fi
    sleep 2
  done
  echo "$label did not become ready" >&2
  return 1
}

wait_for_balance() {
  local label="$1"
  shift
  echo "[verify] waiting for $label confirmed balance"
  for _ in $(seq 1 60); do
    local balance
    balance="$("$@" walletbalance 2>/dev/null | python3 -c "import sys,json; print(int(json.load(sys.stdin).get('confirmed_balance','0')))" 2>/dev/null || echo 0)"
    if [[ "$balance" -gt 0 ]]; then
      echo "[verify] $label confirmed balance: $balance sat"
      return 0
    fi
    sleep 2
  done
  echo "$label never reported a confirmed balance" >&2
  return 1
}

ensure_wallet() {
  local name="$1"
  local port="$2"
  if docker exec "$name" lncli --network=regtest getinfo >/dev/null 2>&1; then
    return
  fi
  python3 - "$port" "$SCRIPT_DIR/state" <<'PY'
import base64, json, ssl, sys, urllib.request
from pathlib import Path
port, state = sys.argv[1], Path(sys.argv[2])
ctx = ssl._create_unverified_context()
password = base64.b64encode(Path(state, "password.txt").read_bytes().strip()).decode()

def call(method, path, body=None):
    data = None if body is None else json.dumps(body).encode()
    request = urllib.request.Request(
        f"https://127.0.0.1:{port}{path}",
        data=data,
        method=method,
        headers={"Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(request, context=ctx, timeout=60) as response:
            raw = response.read().decode() or "{}"
            return response.status, json.loads(raw)
    except urllib.error.HTTPError as error:
        return error.code, {"error": error.read().decode(errors="replace")[:240]}

status, seed = call("GET", "/v1/genseed")
words = seed.get("cipher_seed_mnemonic")
if words:
    path = state / f"lnd-{port}.seed"
    path.write_text(" ".join(words) + "\n")
    path.chmod(0o600)
    status, _result = call("POST", "/v1/initwallet", {
        "wallet_password": password,
        "cipher_seed_mnemonic": words,
    })
    if status == 200:
        sys.exit(0)
status, _result = call("POST", "/v1/unlockwallet", {"wallet_password": password})
sys.exit(0 if status == 200 else 1)
PY
  echo "[verify] initialized wallet for $name"
}

wait_for bitcoind "${BITCOIN_CLI[@]}" getblockcount

ensure_wallet satstreamr-verify-lnd-mint 18081
ensure_wallet satstreamr-verify-lnd-customer 18082

loaded="$("${BITCOIN_CLI[@]}" listwallets | python3 -c "import sys,json; print('default' in json.load(sys.stdin))")"
if [[ "$loaded" != "True" ]]; then
  "${BITCOIN_CLI[@]}" loadwallet default >/dev/null 2>&1 || "${BITCOIN_CLI[@]}" createwallet default >/dev/null
fi

wait_for lnd-mint "${LND_MINT[@]}" getinfo
wait_for lnd-customer "${LND_CUSTOMER[@]}" getinfo

height="$("${BITCOIN_CLI[@]}" getblockcount)"
if [[ "$height" -lt 101 ]]; then
  addr="$("${BITCOIN_CLI[@]}" getnewaddress)"
  "${BITCOIN_CLI[@]}" generatetoaddress 101 "$addr" >/dev/null
fi

fund_node() {
  local label="$1"
  shift
  local balance
  balance="$("$@" walletbalance | python3 -c "import sys,json; print(int(json.load(sys.stdin).get('confirmed_balance','0')))")"
  if [[ "$balance" -gt 0 ]]; then
    echo "[verify] $label already funded ($balance sat)"
    return
  fi
  local node_addr dummy
  node_addr="$("$@" newaddress p2wkh | python3 -c "import sys,json; print(json.load(sys.stdin)['address'])")"
  "${BITCOIN_CLI[@]}" generatetoaddress 10 "$node_addr" >/dev/null
  dummy="$("${BITCOIN_CLI[@]}" getnewaddress)"
  "${BITCOIN_CLI[@]}" generatetoaddress 100 "$dummy" >/dev/null
  wait_for_balance "$label" "$@"
}

fund_node lnd-mint "${LND_MINT[@]}"
fund_node lnd-customer "${LND_CUSTOMER[@]}"

channels="$("${LND_MINT[@]}" listchannels | python3 -c "import sys,json; print(len(json.load(sys.stdin).get('channels',[])))")"
pending="$("${LND_MINT[@]}" pendingchannels | python3 -c "import sys,json; print(len(json.load(sys.stdin).get('pending_open_channels',[])))")"
if [[ "$channels" -eq 0 && "$pending" -eq 0 ]]; then
  pubkey="$("${LND_CUSTOMER[@]}" getinfo | python3 -c "import sys,json; print(json.load(sys.stdin)['identity_pubkey'])")"
  "${LND_MINT[@]}" connect "${pubkey}@lnd-customer:9735" >/dev/null 2>&1 || true
  "${LND_MINT[@]}" openchannel --node_key="$pubkey" --local_amt=1000000 --push_amt=500000
  dummy="$("${BITCOIN_CLI[@]}" getnewaddress)"
  "${BITCOIN_CLI[@]}" generatetoaddress 6 "$dummy" >/dev/null
fi

echo "[verify] waiting for an active channel"
for _ in $(seq 1 30); do
  active="$("${LND_MINT[@]}" listchannels | python3 -c "import sys,json; print(any(c.get('active') for c in json.load(sys.stdin).get('channels',[])))")"
  if [[ "$active" == "True" ]]; then
    break
  fi
  sleep 2
done
if [[ "${active:-False}" != "True" ]]; then
  echo "channel did not become active" >&2
  exit 1
fi

mkdir -p "$CREDS"
docker cp satstreamr-verify-lnd-mint:/root/.lnd/tls.cert "$CREDS/tls.cert"
docker cp satstreamr-verify-lnd-mint:/root/.lnd/data/chain/bitcoin/regtest/admin.macaroon "$CREDS/admin.macaroon"
echo "[verify] bootstrap complete"
