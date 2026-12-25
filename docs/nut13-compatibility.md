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

## Seed preview, not a wallet backup

On the isolated Vite verification stack, open `https://consumer.localhost:5174/app?seed-preview`. Generate disposable test words only. The preview requires development mode and the verification mint URL. It is not part of the production build. Opening the preview does not enroll a wallet. Only automated tests connect disposable vaults to payments.

The browser generates 128 bits of entropy for 12 English BIP-39 words. After confirmation, `satstreamr_seed_preview` stores `v1:` plus base64 of a 16-byte random salt, 12-byte random IV and AES-256-GCM ciphertext with a 16-byte tag. The local password derives the encryption key via PBKDF2-SHA256 (600,000 iterations). It is **not** a BIP-39 passphrase. Recovery from the words does not depend on this password.

This protects the preview entropy at rest, not spendable Cashu proofs or the payment journal. A weak password permits offline guessing. It does not defend against malicious scripts, browser extensions or an unlocked device. Closing the preview clears references; JavaScript cannot guarantee erasure of strings. There is no reset or overwrite path. Test with `cd e2e && npx playwright test tests/seed-preview.spec.ts`.

## Deterministic payment tests

Run `cd e2e && npx playwright test tests/deterministic-outputs.spec.ts` against the isolated verification stack. Only fresh test profiles enroll. [Output allocation](../frontend/src/lib/output-plan.ts) uses the SDK's [deterministic factories](https://github.com/cashubtc/cashu-ts/blob/846cc46f270d6bf601f0facaa059ca061cde328f/src/model/OutputData.ts#L199-L235) for deposits, preparation, incoming receipts and withdrawal change. Normal wallets keep their random outputs and version 1 journal.

Test wallets use version 2 so older clients reject the journal instead of dropping counters. One write saves the pending plan and next counter per keyset, bound to one mint and seed fingerprint. A locked wallet can settle a saved plan but cannot create a new one. The fingerprint is local, not an authentication mechanism. A stale or partially deleted counter map is unsafe. Never reuse test words or copy the journal between devices.

In regtest a 1,000-sat deposit used counters 0–5. An interrupted preparation reserved 6–17 and recovered after reload without advancing again. A 100-sat withdrawal reserved 18–24, including five unsigned blanks. After 3 sats in total fees, NUT-09 and NUT-07 recovered the same 897 sats and proofs as the wallet. A separate streaming test recovered the streamer's net 1 sat. These checks use known counter bounds, not a clean-profile restore.

## Read-only discovery from a clean profile

Run `cd e2e && npx playwright test tests/deterministic-outputs.spec.ts -g 'discover mixed'` on the verification stack. Use disposable regtest funds and disable debug logging. The test transfers the 12 words in memory after closing the source context. It does not pass the original password, journal, proofs, cookies or counter bounds to the new profile. The app configuration supplies the mint URL.

[Discovery](../frontend/src/lib/proof-discovery.ts) asks the mint for all advertised sat keysets, including inactive ones. It searches counters 0–1,199 per keyset by default, in batches of 100, even across empty batches. Callers can supply a further `{ start, count }` window of up to 1,200 counters. This is bounded coverage, not proof that later signatures do not exist. An unsupported keyset, interrupted request or inconsistent match fails the scan rather than reporting partial totals. A valid but unrelated phrase can return no matches.

The source deposited 1,000 sats, prepared and sent two 2-sat payments, received 1 sat net, then withdrew 100 sats. With fees the wallet held 888 sats. The clean profile lost the first NUT-07 response and retried. Of 510 historical signatures, the unspent set matched the source by amount and sorted signature digest. Spent history totaled 1,156 sats across successive operations, not a net spend. Only aggregate counts, sums and equality flags go to the evidence file.

The returned findings contain sensitive bearer proofs. Do not log or persist them as diagnostics. The verification harness never credits them. `UNSPENT` does not exclude an already delivered token. Neither the scan boundary nor the last signed counter authorizes new output allocation. The source device may still have a usable copy.

## Reconciliation with the original wallet (regtest only)

[Reconciliation](../frontend/src/lib/proof-reconciliation.ts) returns aggregate amounts for one search window, not the wallet balance. On a clean profile every unspent proof is **unverified**. The words cannot distinguish a token held by the user from one already delivered to a streamer. No journal is created and no counters are inferred.

With the original version 2 journal, the scan must match its mint, seed fingerprint and reserved counter bounds. Already credited proofs are counted once. Outgoing tokens, preparation and withdrawal reservations and pending receipt outputs stay held. Spent and pending proofs are never credited. A status check does not acknowledge a streaming payment.

The only new credit path is a pending local deposit. The original quote must be `ISSUED` and every planned output must match an unspent, unreserved discovery in the same window by blinded message, keyset, amount and secret. A partial match, including a plan straddling windows, is insufficient. One journal write credits the deposit and removes the quote. A changed journal or lost tab ownership aborts reconciliation. The scan never issues, swaps, melts or advances counters.

Run `cd e2e && npx playwright test tests/deterministic-outputs.spec.ts -g 'reconciliation credits|delivered but'`. One test discards a successful 100-sat issuance response and reconciles twice. The other blocks the streamer before a swap: the viewer has 97 sats available and 2 held, while a clean profile sees 99 unverified sats. After the streamer claims the payment, the viewer still has 97 sats.

This assumes one intact current journal and no concurrent device. A seed fingerprint cannot authenticate a backup or detect rollback. Do not import a saved journal into this path. Clean-profile spending, cross-device handoff and stale-backup handling remain unresolved.

## Integration requirements

1. Design enrollment and unlocking for users before enabling deterministic outputs outside the harness. Verify the production mint and historical keysets.
2. Preserve counter reservations and reuse the same plan on retries. Track unused ranges: the default scan stops after three empty batches of 100 and can miss later signatures after a large gap. Treat last counter 0 as valid. The tab lock does not coordinate different devices.
3. Keep the original mint identity, keysets, pending quotes, delivered tokens, receipt records and counter metadata in a protected backup. A mnemonic alone cannot reconstruct them. Do not blindly import an old journal or make unknown reservations spendable. See [payment recovery](payment-recovery.md).
4. Existing random proofs are not retroactively derived from a new seed. Back them up before any optional, fee-bearing migration. Test interrupted migration, multiple keysets, concurrent devices and recovery on the intended production mint before rollout.
