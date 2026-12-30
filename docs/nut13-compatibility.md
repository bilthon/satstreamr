# NUT-13 compatibility in Satstreamr

**Decision:** prototype deterministic recovery with the current SDK and the isolated regtest mint. No dependency upgrade is required for the tested `00` keyset. Do not promise seed-only recovery for existing wallets, unknown keysets, or pending payments.

## Tested stack

- Satstreamr `97daf82`: [frontend lockfile](../frontend/package-lock.json) resolves `@cashu/cashu-ts` 2.9.0. [Mint requirements](../infra/requirements-mint.txt) pin `cashu` 0.19.2.
- The isolated verification mint at `127.0.0.1:13338` reported `Nutshell/0.19.2` on `GET /v1/info`. It advertised NUT-07 and NUT-09. `GET /v1/keysets` returned one active sat keyset, prefix `00`, 16 hex characters. No production mint was tested.
- [NUT-13](https://github.com/cashubtc/nuts/blob/fcf80f940ae3669f641bdbc6b0ab28646a66a497/13.md) defines wallet-side derivation. The mint does not need a NUT-13 flag or the seed. It must retain the corresponding signatures for [NUT-09](https://github.com/cashubtc/nuts/blob/fcf80f940ae3669f641bdbc6b0ab28646a66a497/09.md) and answer [NUT-07](https://github.com/cashubtc/nuts/blob/fcf80f940ae3669f641bdbc6b0ab28646a66a497/07.md) state checks. See Nutshell [restore route](https://github.com/cashubtc/nutshell/blob/0.19.2/cashu/mint/router.py#L391-L405) and [ledger](https://github.com/cashubtc/nutshell/blob/0.19.2/cashu/mint/ledger.py#L1100).

## SDK compatibility

Compared `OutputData.createSingleDeterministicData()` with official public vectors. A match required both the secret and blinding factor. Used the BIP-39 seed from the published mnemonic for V1/V2 and the published seed bytes for V3, not the fresh seed used for the regtest test.

| Keyset | Official vectors | Result with 2.9.0 | Tested against Nutshell here? |
| --- | --- | --- | --- |
| `00` V1, legacy BIP-32 | [Counters 0–4](https://github.com/cashubtc/nuts/blob/fcf80f940ae3669f641bdbc6b0ab28646a66a497/legacy/tests/13-tests.md#version-1-secret-derivation) | 5/5 matched | Yes |
| `01` V2, HMAC-SHA256 | [Counters 0–4](https://github.com/cashubtc/nuts/blob/fcf80f940ae3669f641bdbc6b0ab28646a66a497/legacy/tests/13-tests.md#version-2-secret-derivation) | 5/5 matched | No, vectors only |
| `02` V3 | [Counters 0–3](https://github.com/cashubtc/nuts/blob/fcf80f940ae3669f641bdbc6b0ab28646a66a497/tests/13-tests.md) | All four calls rejected | No |

The [SDK derivation code](https://github.com/cashubtc/cashu-ts/blob/846cc46f270d6bf601f0facaa059ca061cde328f/src/crypto/client/NUT09.ts#L12-L55) implements the [legacy V1/V2 specification](https://github.com/cashubtc/nuts/blob/fcf80f940ae3669f641bdbc6b0ab28646a66a497/legacy/13.md). Do not silently fall back to random outputs for an unsupported keyset. Before enabling another mint, verify its actual keysets, restoration support and recovery of historical keys.

## Chrome regtest evidence

The probe loaded Satstreamr's Vite SDK module in four isolated Chrome contexts. It used a fresh, disposable 64-byte seed in memory, not a phrase-entry UI. No original proofs, counter metadata or browser storage were passed between contexts. The mint URL was known. The probe used SDK calls, not the current Satstreamr deposit UI.

| Context | Action | Observed result |
| --- | --- | --- |
| 1 | Pay a 16-sat verification Lightning invoice and issue with counter 0 | One 16-sat proof |
| 2 | Same seed, `restore(0, 10, { keysetId })` and state check | One unspent 16-sat proof, last counter 0 |
| 2 | Spend that restored proof in a real swap with deterministic outputs starting at 1 | Four signatures worth 15 sats, 1 sat fee |
| 3 | Same seed, `batchRestore(300, 100, 0, keysetId)` then `checkProofsStates()` | Five proofs, last counter 4. 16 sats spent, 15 sats unspent |
| 4 | Different seed, scan counters 0–9 | No proofs |

**Do not count restored signatures as balance.** The [SDK scan](https://github.com/cashubtc/cashu-ts/blob/846cc46f270d6bf601f0facaa059ca061cde328f/src/CashuWallet.ts#L899-L975) returns spent proofs too. Filter by [state](https://github.com/cashubtc/cashu-ts/blob/846cc46f270d6bf601f0facaa059ca061cde328f/src/CashuWallet.ts#L1416) and reconcile with outgoing reservations. Even `UNSPENT` does not prove exclusive ownership of a token already delivered to a peer.

## Recovery phrase storage

Every wallet gets 12 English BIP-39 words the first time a wallet page opens. The words, proofs, counters and pending operations share one version 2 record in `localStorage`, so one write updates them together. Older clients reject version 2 instead of dropping counters.

The words are not encrypted. The proofs beside them never were, and pages reload between screens, so a password would be requested on each one without protecting the current balance. Anyone with access to the browser profile, or a script running in the page, can take the words and with them future funds.

## Moving older sats to the phrase

An existing wallet gets its words on the first visit. Its balance does not change. Proofs and unfinished operations from before that moment are listed as `uncovered`, because the words cannot restore them. New proofs are covered immediately.

**Cover older sats** in `/app` shows the mint fee, then swaps the uncovered proofs for deterministic ones ([wallet-migration.ts](../frontend/src/lib/wallet-migration.ts)). Nothing is swapped without that confirmation.

- Each swap handles up to 900 proofs and uses the preparation record, so an interrupted swap is recovered with **Recover preparation** and the rest continues on the next attempt.
- Proofs the mint reports as `SPENT` are removed from the balance and reported. `PENDING` proofs stay.
- Sats worth less than their fee stay uncovered.
- Chrome allows about 5 million characters per origin. A 0.4.1 wallet with 10,000 proofs uses most of it, so the uncovered list stores 12 characters per proof, and the prepared payment cache is dropped if the words do not fit. The words are only shown once stored.
- Unfinished older operations may add uncovered sats later. The option appears again.

Run `cd e2e && npx playwright test tests/deterministic-outputs.spec.ts -g 'older sats|already spent'`.

## Production mint

The operator sets the mint with `VITE_MINT_URL` when building. There is no default. satstreamr.com uses `https://mint.cubabitcoin.org`. Its earlier releases reached the same mint (same public key) through `https://satstreamr.com/mint`, so builds for that mint treat saved records, sessions and tokens with the old URL as their own. The direct URL keeps recovery independent of satstreamr.com.

Checked read-only: Nutshell 0.22.1, NUT-07 and NUT-09 supported, cross-origin requests allowed, and both sat keysets use the `00` format tested here. Regtest runs Nutshell 0.19.2. **Issuing and restoring real funds on the production mint has not been tested.**

## Deterministic payment tests

Run `cd e2e && npx playwright test tests/deterministic-outputs.spec.ts` against the isolated verification stack. [Output allocation](../frontend/src/lib/output-plan.ts) uses the SDK's [deterministic factories](https://github.com/cashubtc/cashu-ts/blob/846cc46f270d6bf601f0facaa059ca061cde328f/src/model/OutputData.ts#L199-L235) for deposits, preparation, incoming receipts and withdrawal change. A stale or partially deleted counter map is unsafe. Never copy the record between devices. Restore from the words.

In regtest a 1,000-sat deposit used counters 0–5. An interrupted preparation reserved 6–17 and recovered after reload without advancing again. A 100-sat withdrawal reserved 18–24, including five unsigned blanks. After 3 sats in total fees, NUT-09 and NUT-07 recovered the same 897 sats and proofs as the wallet. A separate streaming test recovered the streamer's net 1 sat. These checks use known counter bounds, not a clean-profile restore.

## Discovery from a clean profile

Run `cd e2e && npx playwright test tests/deterministic-outputs.spec.ts -g 'third'` on the verification stack. Use disposable regtest funds and disable debug logging. The test transfers the 12 words in memory after closing the source context. It does not pass the original journal, proofs, cookies or counter bounds to the new profile.

[Discovery](../frontend/src/lib/proof-discovery.ts) asks the mint for all advertised sat keysets, including inactive ones. It starts each keyset at counter zero and stops after `gapLimit` consecutive unsigned counters (default 2,000), or at the counter space boundary. Every signature resets the gap, including spent and pending proofs. Requests contain at most 100 outputs. The returned `endExclusive` records coverage by keyset, not a safe allocation cursor. Callers can increase `{ gapLimit }` or explicitly inspect a fixed `{ start, count }` window of up to 1,200 counters. A gap as large as the chosen limit can hide later signatures. An unsupported keyset, interrupted request or inconsistent match fails the scan rather than reporting partial totals. A valid but unrelated phrase can return no matches.

Run the same test file with `-g 'old 1200'` to reproduce the previous cutoff. After 1,199 unused counters, a 100-sat deposit spans counters 1,199–1,201. A gap of 1,199 misses it. The default scan finds all three signatures and stops before counter 3,202 without writing a journal.

The source deposited 1,000 sats, prepared and sent two 2-sat payments, received 1 sat net, then withdrew 100 sats. With fees the wallet held 888 sats. The clean profile lost the first NUT-07 response and retried. Of 510 historical signatures, the unspent set matched the source by amount and sorted signature digest. Spent history totaled 1,156 sats across successive operations, not a net spend. Only aggregate counts, sums and equality flags go to the evidence file.

The returned findings contain sensitive bearer proofs. Do not log or persist them as diagnostics. `UNSPENT` does not exclude an already delivered token. Neither the scan boundary nor the last signed counter authorizes new output allocation. The source device may still have a usable copy.

## Restoring a wallet

[`restoreWallet`](../frontend/src/lib/wallet-restore.ts) needs the 12 words and the mint URL. It is available under **Wallet recovery** in `/app` while the wallet holds no funds, and replaces that empty wallet's words. Unpaid invoices and past payment records stay. Any mint URL other than the app's is refused.

- Credits every `UNSPENT` proof, including a token already sent to a streamer who has not claimed it. Whoever spends it first gets it. This is an accepted risk for small streaming payments.
- Reports `PENDING` proofs without crediting them. They are not tracked afterwards. If a pending withdrawal later fails, recovering them requires another restore into an empty wallet.
- Resumes each keyset at its last signed counter plus one, counting spent and pending signatures. See [counter reuse](nut13-counter-reuse.md) for collisions with operations the old device left unfinished.
- Changes nothing if the scan fails, finds no activity or storage fails.
- Waits and continues when the mint limits the request rate. A search needs at least 20 requests per sat keyset.

Stop using the old device after restoring. Two active copies of the same words can spend each other's proofs.

`cd e2e && npx playwright test tests/deterministic-outputs.spec.ts -g 'third'` deposits, pays, receives and withdraws on one profile, restores and repeats all four on a second, then restores on a third. Proofs match exactly after each restore.

## Remaining work

1. Test a small deposit, withdrawal and restore with real sats on the production mint.
2. cashu-ts 2.9.0 cannot use `02` keysets. If the mint activates one for sats, new deposits and payments stop until the SDK is upgraded.
3. Nothing coordinates two devices using the same words.
