#!/usr/bin/env bash
# Pay one regtest invoice from the verification customer node.
set -euo pipefail

invoice="${1:-}"
case "$invoice" in
  lnbcrt*) ;;
  *)
    echo "refusing to pay an invoice that does not start with lnbcrt" >&2
    exit 1
    ;;
esac

docker exec satstreamr-verify-lnd-customer lncli --network=regtest payinvoice --force "$invoice"
