# Payment recovery

Streaming payments retain the same token until settlement is confirmed. A missing reply does not authorize another debit or a refund. Streaming payments, wallet preparation, Lightning deposits, and Lightning withdrawals have separate recovery paths.

## State ownership

`payment-journal.ts` stores spendable proofs, outgoing payment progress, and incoming receipts in one versioned `localStorage` value. The key remains `satstreamr_wallet_proofs`. A legacy proof array is read without modification and migrates on the next write. Invalid stored data stops payments instead of replacing the wallet with an empty array.

| Transition | Durable change before proceeding |
| --- | --- |
| Viewer reserves a payment | Remove its proofs from the spendable balance and record the encoded token together. |
| Streamer prepares a claim | Save the output messages, blinding factors, secrets, and mint keys before submitting the swap. |
| Streamer receives signatures | Credit the new proofs and mark the receipt credited together, before sending ACK. |
| Viewer receives ACK | Advance the payment counter and total, and clear the pending token together. |

The journal contains wallet secrets. Do not include its contents in diagnostics, screenshots, or shared issue reports. Data-channel logs include message types, not tokens.

## Multiple tabs

One tab controls a wallet at a time. Other tabs display the available balance but cannot join a session, capture media, or move funds. To switch tabs, close the controlling tab or navigate it away from the app, then select **Try again** in the other tab. This reloads the requested URL and reads the saved journal. It does not transfer live media or session membership.

`/app`, `/app/live`, and `/app/session` request the same exclusive Web Lock before mounting. The lock covers the document lifetime, including waits on the mint. Journal and prepared-group writes and mint submissions also check ownership. `storage` events refresh read-only balances; they do not grant permission to write.

On `pagehide` the document revokes write permission and releases the lock. Restoring from the back-forward cache forces a fresh load so that old callbacks cannot write again. The browser releases the lock on a crash. A suspended tab can retain it. We never take over based on a timer. A request already sent to the mint can still succeed; use the recovery paths below.

Use current Chrome, Edge, Firefox or Safari with Web Locks available in a secure context (HTTPS or trusted localhost). Missing or denied lock access leaves the wallet read-only. The browser tests exercise Chrome, including denied access. Close old app versions before upgrading: a client that does not follow this protocol can still write to storage.

`e2e/tests/wallet-tabs.spec.ts` opens pages sharing an origin and browser context. It races writes, checks balance updates, navigates back, crashes the owner, and hands off a regtest withdrawal after losing the mint response.

## Retry behavior

The viewer retransmits the pending token every five seconds. A pending reply or repeated missing confirmation pauses new spending. There is no new token for a missed interval and no catch-up billing. A reload loads the pending token even if the available balance is zero or the video has not resumed.

The receiver shares concurrent attempts for the same chunk and token. A credited receipt repeats its ACK without contacting the mint or crediting the wallet again. A different token for the same recorded chunk is rejected. Receipt keys include the mint, session, and chunk.

`cashu-receipt.ts` gives each mint operation ten seconds to respond. A timeout does not imply server cancellation. The saved outputs remain authoritative even if the original request completes later.

On retry, the receiver asks `/v1/restore` for those exact outputs. Complete matching signatures recover the proofs. If no signatures are available, every input must be unspent before another swap uses the same outputs. Partial restoration, pending inputs, spent inputs without recoverable outputs, and storage failures leave the payment unresolved. None of these cases refunds the viewer or creates a replacement payment.

## After a session ends

Open `/app` with the original wallet and select **Check streaming payments**. This is a manual check. It does not join the room, require signaling, send another payment, or change session statistics. The card identifies each transfer by public session code, payment number and direction. The incoming amount is nominal before the check and net of mint fees when credited.

| Result | What happens |
| --- | --- |
| Incoming, credited | The wallet restores the saved outputs or completes the original claim if every input is unspent. One journal write credits the proofs and marks the receipt credited. The card drops this item on the next check or reload. |
| Outgoing, spent | The mint reports every proof spent. This does not identify the recipient. The wallet keeps the original token for a possible rejoin and records the result without faking an ACK or advancing counters. |
| Outgoing, unspent | The streamer might already hold the token. It remains reserved. Check again later; do not send another payment. |
| Not confirmed | Missing, mixed, pending or unavailable evidence does not authorize a refund. Keep the wallet data and retry. A record for another mint requires the original configuration. |

Only the tab holding the wallet lock can reconcile. Repeated clicks share one check. Unresolved records have no expiry or automatic deletion. Credited receipts remain as duplicate protection even after the resulting proofs are spent. There is no recovery-data export or import. Never send the raw journal to support or restore an older copy over a live wallet. Share only the displayed direction, amount, status and payment number if needed.

`e2e/tests/stream-reconciliation.spec.ts` interrupts a swap before and after mint commitment, then leaves and reloads both wallets. `connection-recovery.spec.ts` drops an ACK and expires membership before the viewer checks the payment.

## Wallet preparation

`preSplitProofs(rate, budget)` caps the value of all ready payment groups plus the fees of new swaps in that call. Existing groups and exact proofs count toward the limit without another fee. A larger input can fund a smaller plan: the mint returns the excess as change. Reducing the limit removes surplus groups from the plan, not proofs from the wallet.

For example, with 100 sats, a 10-sat budget, a 2-sat rate and a 1-sat swap fee, four groups hold 8 sats and 91 sats remain outside the plan. The wallet still holds 99 sats. No payment has been sent. The session UI sets the budget from its rate, as described below. This preparation limit is not a session spending limit.

Before the first `/v1/swap` request, the wallet reserves the selected inputs and saves the exact blinded outputs for the payment groups and change in the same journal write. If that write fails, the wallet does not submit a swap. A network failure or an unsuccessful local credit leaves the inputs reserved, not spendable.

A session prepares about 30 minutes of payments at its rate (at least 10), not the whole balance. The mint charges for each proof later spent, so splitting everything made withdrawals cost about 5% at 2 sats per payment and could fill browser storage. When half of the prepared payments are used, the session prepares more in the background while it keeps paying with the rest. Sats being split still count in the session balance. Reloading or reconnecting keeps the prepared payments and does not pay another fee.

If a refill fails, it is retried every 10 seconds. Payments wait, without ending the session, if the prepared ones run out first. The viewer is asked for funds only when the remaining sats cannot cover another payment and its fee.

Return to `/app` and select **Recover preparation** to reconcile a pending swap. Starting preparation also checks for an unfinished swap first. The wallet asks the original mint to restore the saved outputs. If the mint returns no signatures and every input is unspent, it can submit the identical swap. Partial results, unknown input states, and an unavailable mint keep the reservation pending.

The wallet credits all outputs and removes the reservation in one write. It then rebuilds the payment groups. The group list is a cache, not a second source of spendable funds. Recovery requires the original browser storage and mint. Do not downgrade the frontend while a preparation is pending. Earlier versions do not preserve this journal field.

`e2e/tests/wallet-preparation.spec.ts` checks partial budgets, reuse after reload, and fees across two swaps. It also exercises a blocked submission, a lost successful response, and failed local credit. Each test reloads the wallet and checks the final balance and number of completed swaps. The lost-response test also blocks restoration before allowing a successful retry.

## Lightning deposits

The wallet saves the mint URL, quote ID, and amount before displaying an invoice. If that write fails, the app does not show a payable invoice. The same deposit path handles the home wallet, join top-ups, and in-session top-ups.

Return to `/app` in the same browser profile and origin after an interruption. The wallet checks saved deposits on page load. Select **Check deposits** to check again. The pending total includes unpaid invoices and is not spendable. If you already paid, do not pay again.

For a paid quote, the wallet saves the exact output secrets and blinding factors before requesting issuance. If a plan exists, it first asks the original mint to restore those outputs. Only a paid, unissued quote allows another submission, with the same outputs. An `ISSUED` response alone is not a credit. Incomplete signatures or unavailable mint state leave the record pending.

The wallet adds the proofs and removes the pending quote in one journal write. Concurrent checks in the controlling tab share an attempt. A local polling timeout does not prove invoice expiry. Unpaid quotes remain recorded, including old invoices. Do not clear browser storage or downgrade while a deposit is pending. Deposits created before this change have no recovery record.

`e2e/tests/deposit-recovery.spec.ts` checks invoice suppression when storage fails, reload after payment, blocked issuance, a dropped issuance response, failed local credit, and a second reload after recovery. The tests disable traces and capture only wallet status after leaving the invoice screen.

## Lightning withdrawals

If a withdrawal is pending, **do not pay again**. Open `/app` in the original browser profile and origin. The app checks the original quote on load. Select **Check withdrawal** to repeat the check. Neither action submits a payment. The pending card shows the invoice amount and the total reserved, which can be larger because the mint spends whole proofs.

The wallet and session cash-out use the same flow. Before `POST /v1/melt/bolt11`, one journal write removes the selected proofs from the spendable balance and saves them with the original quote, mint, expiry, fees, and NUT-08 blank outputs. A failed reservation prevents submission. Only one withdrawal can be pending.

| Original mint response | Wallet action |
| --- | --- |
| `PAID` | Unblind the change signatures using the saved outputs. If change is missing, try `/v1/restore`. Check the amount against the input fee and fee reserve. Credit change and clear the reservation in one write. |
| `UNPAID` | Keep the funds reserved while the quote is live. Release them only if the reported expiry matches the saved expiry, that time has passed, and every input is `UNSPENT`. |
| `PENDING`, conflicting or incomplete evidence, unavailable mint, or failed local write | Keep the reservation. Do not replace the payment or refund the inputs. |

An unavailable quote, missing expiry, or unrecoverable change can leave the withdrawal pending indefinitely. Expiry checks rely on the browser clock and the mint honoring quote expiry. Do not clear browser storage or downgrade to remove a pending withdrawal.

`e2e/tests/withdraw.spec.ts` checks reservation failure, blocked submission, lost replies, missing change, and failed local credit. It counts quotes and payment requests, reloads twice, and checks settlement independently with the receiving Lightning node. `frontend/src/payments/session-wallet.test.ts` also checks delayed responses, conflicting results, and the conditions for returning unspent proofs.

## Video grace period

The streamer starts a fixed 30-second deadline on the first pending receipt reply. Video and audio continue during this grace period. Both participants see a countdown in the side panel, outside the video.

The deadline belongs to that payment chunk. Retries do not extend it. The streamer saves it with session membership and publishes it on the payment channel. Reloading restores the original deadline before attaching camera or screen tracks.

At expiry, the streamer disables its outgoing media tracks. This sends black video and silent audio without closing the payment channel or stopping capture. Browser timer throttling can delay enforcement until the next timer callback. Both participants show the video-paused state.

Confirmation of that chunk clears the deadline and enables media again, unless the separate exhausted-balance pause still applies. An older chunk's confirmation does not clear the current grace period. The existing payment retry loop keeps running with media disabled. The next new payment waits the normal interval; missed intervals are not billed.

## Limits

- Ownership applies only to cooperating pages sharing the same origin and browser storage partition. Different profiles and devices have independent wallets.
- Recovery requires the same browser storage and a mint that supports restoration. Clearing storage destroys the saved secrets. Payments sent before this journal existed have no recovery records. Old frontend versions cannot read the new journal format.
- Confirmed receipts remain stored to prevent old retries from crediting spent funds again. Retention and export controls are not implemented. A storage quota failure pauses settlement without discarding its existing recovery data.
- The receiver still supports one viewer per session. Multiple viewers require a participant identifier in the receipt key.

## Verification

`frontend/src/payments/session-payments.test.ts` covers receiver recreation, lost mint responses, hung requests, storage failures, mixed input states, zero-balance sender recovery, and duplicate receipts. `payment-scheduler.test.ts` covers retries and failed confirmation persistence.

`e2e/tests/payment-recovery.spec.ts` uses the isolated regtest mint. It drops an ACK, blocks mint requests, and discards a successful swap response before reloading both participants. The assertions check wallet balances and the number of swaps. A prolonged outage also checks actual media track state, reload during grace, recovery with the payment channel still open, and the next regular debit without catch-up charges. Evidence is under `.verify-evidence/payment-recovery/`.
