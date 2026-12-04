#!/usr/bin/env bash
# Open the verification frontend in Chrome, ignoring certificate errors only for
# the certificate frontend.sh serves on producer.localhost and consumer.localhost.
#
#   bash infra/verify/browser.sh                 # launch Chrome on both origins
#   bash infra/verify/browser.sh --print-flags   # print the Chrome flags for another launcher
#   bash infra/verify/browser.sh --headless=new --dump-dom https://consumer.localhost:5174/
#
# The flag pins the served certificate's public key, so it never trusts any other
# certificate. The hash is read at launch because plugin-basic-ssl renews the
# certificate every 30 days.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
STATE="$SCRIPT_DIR/state"
CHROME="${CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
URLS=(https://producer.localhost:5174/ https://consumer.localhost:5174/)

spki="$(openssl s_client -connect 127.0.0.1:5174 -servername producer.localhost </dev/null 2>/dev/null \
  | openssl x509 -pubkey -noout 2>/dev/null \
  | openssl pkey -pubin -outform der 2>/dev/null \
  | openssl dgst -sha256 -binary | base64)"
# An empty input still hashes, so compare against the hash of nothing.
if [[ "$spki" == "$(printf '' | openssl dgst -sha256 -binary | base64)" ]]; then
  echo "browser: no certificate on 127.0.0.1:5174; run bash infra/verify/frontend.sh first" >&2
  exit 1
fi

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
