#!/usr/bin/env bash
# Open the verification frontend in Chrome, ignoring certificate errors only for
# the certificate frontend.sh serves on producer.localhost and consumer.localhost.
#
#   bash infra/verify/browser.sh                 # launch Chrome on both origins
#   bash infra/verify/browser.sh --print-flags   # print the Chrome flags for another launcher
#   bash infra/verify/browser.sh --headless=new --dump-dom https://consumer.localhost:5174/
#
# The flag pins the served certificate's public key: Chrome accepts any
# certificate signed with that key, and nothing else. Only frontend.sh holds the
# key, under infra/verify/state/basic-ssl. The hash is read at launch because
# plugin-basic-ssl renews the certificate, with a new key, every 30 days.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
STATE="$SCRIPT_DIR/state"
CHROME="${CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
URLS=(https://producer.localhost:5174/ https://consumer.localhost:5174/)

pubkey="$(openssl s_client -connect 127.0.0.1:5174 -servername producer.localhost </dev/null 2>/dev/null \
  | openssl x509 -pubkey -noout 2>/dev/null || true)"
if [[ -z "$pubkey" ]]; then
  echo "browser: no certificate on 127.0.0.1:5174; run bash infra/verify/frontend.sh first" >&2
  exit 1
fi
spki="$(openssl pkey -pubin -outform der <<<"$pubkey" | openssl dgst -sha256 -binary | base64)"

flags=(
  "--user-data-dir=$STATE/chrome-profile"
  "--ignore-certificate-errors-spki-list=$spki"
  --no-first-run
  --no-default-browser-check
)

if [[ "${1:-}" == "--print-flags" ]]; then
  printf '%s\n' "${flags[@]}"
  exit 0
fi

if [[ $# -gt 0 ]]; then
  exec "$CHROME" "${flags[@]}" "$@"
fi
exec "$CHROME" "${flags[@]}" "${URLS[@]}"
