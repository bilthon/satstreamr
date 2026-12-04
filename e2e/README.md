# Real-stack Playwright tests

Start the isolated infra/verify stack and verification frontend following
`../.cursor/skills/verify-satstreamr/SKILL.md`, then run from the repository root:

```sh
cd e2e && npm install && npx playwright test
```

After installation, `cd e2e && npm test` reruns the flows. Installed Google
Chrome is required; do not download Playwright browsers. Global setup fails
fast on the stack doctor, mines one regtest block, and waits for both LND nodes
to sync. Tests run sequentially with fresh, separate tutor/viewer contexts;
closing those nonpersistent contexts discards their wallets without touching
any developer browser. No stack shutdown is performed.

The deposit flow follows `../.cursor/skills/verify-satstreamr/features/deposit.md`.
It saves `paid.aria.txt` (including the origin URL), `paid.png`, `pay.txt`,
`mint-info.json`, `pay-command.txt`, `invoice.txt`, and `balance.txt` under
`../.verify-evidence/deposit/`. Each run overwrites those proof files.

The other flows follow their feature files in the same directory and write to
`../.verify-evidence/<flow>/`:

| Spec | Feature file | Evidence |
| --- | --- | --- |
| `tests/stream.spec.ts` | `start-streaming.md`, `join-stream.md` | `start-streaming/`, `join-stream/` |
| `tests/tip-sound.spec.ts` | `tip-sound.md` | `tip-sound/` |
| `tests/withdraw.spec.ts` | `withdraw.md` | `withdraw/` |

Run one flow with `npx playwright test tests/<flow>.spec.ts`. Tests run headless;
add `--headed` to watch the two browsers, or `--ui` to step through them.

When a test fails, its full trace (actions, DOM snapshots, network, console of
both browsers) is kept under `test-results/`; open it with
`npx playwright show-trace test-results/<test>/trace.zip`.
