# Deposit

Deposit lets a person add sats to the home wallet by paying a Lightning invoice. The balance on the home page is the proof that the mint issued tokens.

## Sub-features

- `deposit-open` opens the deposit dialog from the home wallet.
- `deposit-invoice` creates a regtest invoice for an amount the person typed.
- `deposit-pay` credits that amount after the invoice is paid.

## How to get to it (user POV)

- On the home page, choose `Deposit` in the wallet.

## Driving it with verify-satstreamr

Preconditions:

- `bash infra/verify/doctor.sh` prints `doctor: ok`.
- The page is the origin whose wallet should receive the sats. The viewer funds `https://consumer.localhost:5174/`. The tutor funds `https://producer.localhost:5174/`.
- `#balance-display` reads `0`.

- **Open deposit.** Choose `Deposit`. The dialog `Deposit via Lightning` is shown.
- **Enter amount.** Type `100` into `Amount in satoshis`.
- **Create invoice.** Choose `Generate Invoice`. `#deposit-invoice-text` shows one string that starts with `lnbcrt`. Save that string.
- **Pay invoice.** Run `bash infra/verify/pay-invoice.sh '<that invoice>'`. The command exits 0 and the customer node's payment succeeds.
- **Confirm the credit.** Within 8 seconds, the dialog says `Deposited 100`. After that it resets. `#balance-display` reads `100` and stays there.
- **Proof.** Save the accessible snapshot and a screenshot to `.verify-evidence/deposit/paid.aria.txt` and `.verify-evidence/deposit/paid.png`. Save the pay command's stdout to `.verify-evidence/deposit/pay.txt`. Save `curl -fsS http://127.0.0.1:13338/v1/info` to `.verify-evidence/deposit/mint-info.json`.

## Gotchas

- The invoice is regtest. `pay-invoice.sh` rejects anything that does not start with `lnbcrt`.
- The status text alone is not the proof. The home balance has to show the credited sats after the dialog reports the deposit.
- Polling can take more than one interval. `#deposit-status` says `Waiting for payment…` until the mint credits the tokens. The line `Deposited 100` stays for 8 seconds and then the dialog resets. `#balance-display` stays at `100`. Read the balance after the credit. Do not fail the journey because the success line already cleared.
- Port 3338 is the developer's mint. A deposit paid there does not prove this stack.
- The wallet lives in `localStorage` for the origin that deposited. `producer.localhost` and `consumer.localhost` do not share it. Clearing storage on port 5173 destroys the developer's wallet.
