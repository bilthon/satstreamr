# Satstreamr verification map

This directory is the maintained source for verifying Satstreamr's user-facing behavior. Read this index before driving the app, then use the matching feature file.

## Baseline preconditions

- The verification stack is the one `bash infra/verify/up.sh` started. Doctor must print `doctor: ok`.
- Open the tutor at `https://producer.localhost:5174/` and the viewer at `https://consumer.localhost:5174/`. Use `bash infra/verify/browser.sh`, or its `--print-flags`, so the browser accepts the stack's self-signed certificate on both names.
- Each origin has its own home wallet, and each starts at `0`. A balance left by an earlier proof on that same name is not this baseline. `127.0.0.1` is a third wallet. Do not fund it and call it the viewer's.
- Do not drive `https://127.0.0.1:5173/`, port 3338, port 8080, or the Polar containers.

## Driving conventions

- Deposit, start-streaming with join-stream, tip-sound and withdraw have committed Playwright specs in `e2e/tests/`. Run them with `cd e2e && npm test`; they produce the proof files each feature file lists.
- [Rejoin](./rejoin.md) has `e2e/tests/rejoin.spec.ts`: tutor reload with continuing payments and bad-token rejection; run `cd e2e && npx playwright test tests/rejoin.spec.ts --output=../.verify-evidence/rejoin/playwright-output`.
- Start every recipe from the baseline unless its preconditions say otherwise.
- Prefer the accessible name, then the id listed in the skill.
- Pay Lightning only with `bash infra/verify/pay-invoice.sh`.
- Capture the action and the state it produced. A final screenshot by itself is not the proof.
- Leave `.verify-evidence/` in place when cleaning up.

## Proof and skip reporting

- Record the feature id and the entry point that was driven.
- If a precondition is missing, stop and write the failed command and the missing piece under that feature's Gotchas. Do not drive a different stack or a different entry point and call it the same proof.

## Features

- [Deposit](./deposit.md) funds the home wallet from a regtest Lightning invoice.
- [Withdraw](./withdraw.md) sends that balance back to a Lightning invoice.
- [Start streaming](./start-streaming.md) opens a tutor room on this run's signaling server, `ws://127.0.0.1:18080`.
- [Join a stream](./join-stream.md) enters a session as the viewer on that same server.
- [Tip sound](./tip-sound.md) plays when the tutor is paid. It needs a live session on that server.
