# Reusing a Cashu output counter during recovery

**Status:** false credits fixed, see [Fix](#fix). The findings below describe the code before it.

On `develop` at `7fcc415`, Nutshell rejected all four duplicate outputs. Satstreamr initially left all four operations pending, but a recovery attempt incorrectly closed three of them. One wallet displayed 16 sats after reload even though NUT-07 classified the credited proof as `SPENT`.

## Reproduce

Use the isolated verification stack only. From the repository root with Chrome, frontend and e2e dependencies installed, run:

```sh
bash infra/verify/doctor.sh
node e2e/experiments/counter-reuse.mjs
```

This experiment pays eight disposable regtest invoices per run. It does not run in the normal Playwright suite. Keep browser and protocol debugging disabled. The experiment writes aggregate results to `.verify-evidence/nut13-counter-reuse/result.json`. Exit 2 flags incorrect application recovery, 1 means an experiment or mint check failed, 0 means none of the tested false credits or incorrectly cleared reservations was observed.

## Controlled ordering

Each case uses two fresh Chrome contexts sharing only an ephemeral test seed and the configured verification mint. B checks counter 0 while A has a paid quote but has not submitted its issuance. A then obtains a 16-sat signature at counter 0. B uses Satstreamr's deterministic allocator starting at 0. This forces the ordering reproducibly. It is not a measurement of simultaneous requests, the probability of a race or the behavior of a future restoration UI.

The stack used Nutshell 0.19.2 and cashu-ts 2.9.0 with one active V1 sat keyset. The finalized script produced identical aggregate files on two independent runs. Every B submission returned HTTP 400, code 11003 (already signed). Every B balance was zero just after rejection. The table shows what happened when invoking the existing recovery functions **before** the separate SDK control.

| A proof | B operation | Mint evidence after recovery | Satstreamr recovery | Balance after reload |
| --- | --- | --- | --- | ---: |
| 16 unspent | 16 deposit | B quote still `PAID` | Stored A proof, dropped B quote | 16 |
| 16 unspent | 17 inputs → 16 preparation | Both inputs still `UNSPENT` | Stored A proof, dropped B reservation | 16 |
| 16 unspent | 8 deposit | B quote still `PAID` | Kept B pending | 0 |
| 16 spent | 16 deposit | B quote still `PAID` | Stored A spent proof, dropped B quote | 16 |

For the swap, B obtained separate 1- and 16-sat inputs at counters 20 and 21. NUT-07 returned `UNSPENT` for both before submission, immediately after rejection and after application recovery. The wallet no longer listed those inputs as available or reserved. No 1-sat swap fee was actually paid.

For each deposit the test harness retained the original B quote independently of application storage. Only after observing explicit rejection and `PAID` did the SDK control submit that same quote with a distinct output at counter 1. All three controls returned HTTP 200, the expected amount in a new `UNSPENT` proof and `ISSUED` on the quote. No second Lightning payment was made for that quote. This was not automatic Satstreamr recovery. The reload column is the UI after the SDK control, which never writes to Satstreamr storage.

## Positive controls

Both existing lost-successful-response journeys passed on the same stack. In those cases the mint really did complete the requested operation. Reproduce with `cd e2e && npx playwright test tests/deposit-recovery.spec.ts tests/wallet-preparation.spec.ts -g 'lost response'`.

## Fix

NUT-09 identifies outputs, not the operation that produced them. Before crediting restored signatures, Satstreamr now requires:

- Deposits: the original quote is `ISSUED` and every restored proof is `UNSPENT`.
- Preparation and incoming receipts: every input is `SPENT` and every restored proof is `UNSPENT`.
- No earlier code 11003 rejection for that plan. The rejection is saved as `conflict` in the journal, so a later quote or input change cannot revive the plan.

Otherwise the operation stays pending with its recovery data. Rerunning the experiment gave 0 incorrect recoveries out of 4 (previously 3), with a zero balance and the pending record kept after reload.

## Resolving a conflict

An output that is already signed can never be signed again, so a plan rejected with code 11003 cannot complete later. Satstreamr therefore replaces it safely:

- Deposits: if the quote is still `PAID`, issue it with new counters, up to three attempts per check.
- Preparation: if every input is still `UNSPENT`, release the inputs back to the balance.
- Incoming receipts: if every input is still `UNSPENT`, claim the token with new counters on the next retry.

A timeout or any other error never replaces a plan.

The experiment now checks this behavior: deposits receive their own amount in unspent proofs and the rejected swap returns its 17 sats. The table above predates it. The separate SDK control was removed because the app now performs that step.

## Remaining limits

- If the code 11003 reply itself is lost, no conflict is saved. The quote, input and proof state checks still apply.
- Withdrawal change was not tested with a reused counter.
