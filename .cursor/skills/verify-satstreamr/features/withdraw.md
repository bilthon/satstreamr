# Withdraw

Withdraw lets a person paste a Lightning invoice and send sats from the home wallet. The lower balance and the paid invoice are the proof.

## Sub-features

- `withdraw-open` opens the withdraw panel from the home wallet.
- `withdraw-pay` pays a regtest invoice and reduces the balance by the amount plus fees.

## How to get to it (user POV)

- On the home page, choose `Withdraw` in the wallet.

## Driving it with verify-satstreamr

Preconditions:

- `bash infra/verify/doctor.sh` prints `doctor: ok`.
- The page is the origin that holds the balance, `https://producer.localhost:5174/` or `https://consumer.localhost:5174/`.
- `#balance-display` is greater than the invoice amount plus the mint's melt fee. A deposit of `1000` is enough for a `100` sat invoice. A zero balance fails this journey.

- **Create the invoice.** Run `docker exec satstreamr-verify-lnd-customer lncli --network=regtest addinvoice --amt 100`. Save the `payment_request`. It starts with `lnbcrt`.
- **Open withdraw.** Choose `Withdraw`. The heading `Withdraw via Lightning` is shown.
- **Paste and pay.** Paste the payment request into the invoice box and choose `Pay Invoice`. The status reports success, and `#balance-display` is lower than it was before the click.
- **Confirm settlement.** Run `docker exec satstreamr-verify-lnd-customer lncli --network=regtest lookupinvoice <payment_hash>`. `state` is `SETTLED`.
- **Proof.** Save the snapshot and screenshot to `.verify-evidence/withdraw/paid.aria.txt` and `.verify-evidence/withdraw/paid.png`, and the lookup output to `.verify-evidence/withdraw/lookup.txt`.

## Gotchas

- An invoice created by the mint's own node, or by Polar, is not this journey.
- The balance drop includes a fee. Assert that it fell, and that the invoice is settled. Do not require the balance to fall by exactly 100.
- This journey is unverified until a run completes it. A missing balance is a failed precondition, not a reason to skip the lookup.
