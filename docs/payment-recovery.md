# Streaming payment recovery

Streaming payments retain the same token until settlement is confirmed. A missing reply does not authorize another debit or a refund. This recovery applies to the streaming payment itself, not to initial wallet preparation, Lightning deposits, or withdrawals.

## State ownership

`payment-journal.ts` stores spendable proofs, outgoing payment progress, and incoming receipts in one versioned `localStorage` value. The key remains `satstreamr_wallet_proofs`. A legacy proof array is read without modification and migrates on the next write. Invalid stored data stops payments instead of replacing the wallet with an empty array.

| Transition | Durable change before proceeding |
| --- | --- |
| Viewer reserves a payment | Remove its proofs from the spendable balance and record the encoded token together. |
| Streamer prepares a claim | Save the output messages, blinding factors, secrets, and mint keys before submitting the swap. |
| Streamer receives signatures | Credit the new proofs and mark the receipt credited together, before sending ACK. |
| Viewer receives ACK | Advance the payment counter and total, and clear the pending token together. |

The journal contains wallet secrets. Do not include its contents in diagnostics, screenshots, or shared issue reports. Data-channel logs include message types, not tokens.

## Retry behavior

The viewer retransmits the pending token every five seconds. A pending reply or repeated missing confirmation pauses new spending. There is no new token for a missed interval and no catch-up billing. A reload loads the pending token even if the available balance is zero or the video has not resumed.

The receiver shares concurrent attempts for the same chunk and token. A credited receipt repeats its ACK without contacting the mint or crediting the wallet again. A different token for the same recorded chunk is rejected. Receipt keys include the mint, session, and chunk.

`cashu-receipt.ts` gives each mint operation ten seconds to respond. A timeout does not imply server cancellation. The saved outputs remain authoritative even if the original request completes later.

On retry, the receiver asks `/v1/restore` for those exact outputs. Complete matching signatures recover the proofs. If no signatures are available, every input must be unspent before another swap uses the same outputs. Partial restoration, pending inputs, spent inputs without recoverable outputs, and storage failures leave the payment unresolved. None of these cases refunds the viewer or creates a replacement payment.

## Limits

- This retains the existing single-writer wallet assumption. Concurrent wallet mutations from multiple tabs on the same origin are not serialized. A `localStorage` write is atomic, but a read-modify-write across tabs is not a transaction.
- Recovery requires the same browser storage and a mint that supports restoration. Clearing storage destroys the saved secrets. Payments sent before this journal existed have no recovery records. Old frontend versions cannot read the new journal format.
- Confirmed receipts remain stored to prevent old retries from crediting spent funds again. Retention and export controls are not implemented. A storage quota failure pauses settlement without discarding its existing recovery data.
- An ended session does not yet have a wallet UI for reconciling abandoned pending payments. Their records remain stored.
- The receiver still supports one viewer per session. Multiple viewers require a participant identifier in the receipt key.
- The 30-second mint-outage video grace policy is not implemented by this change. Payment recovery and the existing paused-payment banner work independently of that policy.

## Verification

`frontend/src/payments/session-payments.test.ts` covers receiver recreation, lost mint responses, hung requests, storage failures, mixed input states, zero-balance sender recovery, and duplicate receipts. `payment-scheduler.test.ts` covers retries and failed confirmation persistence.

`e2e/tests/payment-recovery.spec.ts` uses the isolated regtest mint. It drops an ACK, blocks mint requests, and discards a successful swap response before reloading both participants. The assertions check wallet balances and the number of swaps. Evidence is under `.verify-evidence/payment-recovery/`.
