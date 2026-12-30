import type { CashuWallet, MintKeys, Proof } from '@cashu/cashu-ts';
import { buildWallet, decomposeAmount, proofSum, recoverPreparation, SWAP_PROOF_LIMIT } from './cashu-wallet.js';
import { mintRequest, withinRateLimit } from './mint-outputs.js';
import { readWalletJournal } from './payment-journal.js';
import { requireWalletOwner } from './wallet-ownership.js';
import { reservePreparation, settlePreparation } from './wallet-preparation.js';
import { secretKey, uncoveredProofs, walletSecrets } from './wallet-seed.js';
import { updateWallet } from './wallet-store.js';

export interface MigrationQuote {
  amount: number;
  fee: number;
  /** Counted in the balance, but the mint has already accepted them once. Release 0.4.1 could put them back after a lost reply. */
  alreadySpent: number;
  /** Part of a payment in progress, or worth less than the fee. */
  notMoved: number;
}

export type OnProgress = (done: number, total: number) => void;

// The quote already asked about every proof. Asking again would double the load on a public mint.
const known = new Map<string, string>();

async function loadStates(wallet: CashuWallet, proofs: Proof[], onProgress?: OnProgress): Promise<void> {
  const missing = proofs.filter(proof => !known.has(proof.secret));
  for (let i = 0; i < missing.length; i += 100) {
    const part = missing.slice(i, i + 100);
    const states = await withinRateLimit(() => wallet.checkProofsStates(part));
    if (states.length !== part.length) throw new Error('Incomplete proof states');
    part.forEach((proof, j) => known.set(proof.secret, states[j]!.state));
    onProgress?.(i + part.length, missing.length);
  }
}

/** Splits usable proofs into swaps. Spent and pending proofs cannot be moved. */
async function inspect(onProgress?: OnProgress) {
  requireWalletOwner();
  const { wallet, mintKeys }: { wallet: CashuWallet; mintKeys: MintKeys } = await mintRequest(buildWallet());
  const uncovered = uncoveredProofs(readWalletJournal()).sort((a, b) => b.amount - a.amount);
  await loadStates(wallet, uncovered, onProgress);
  const having = (state: string) => uncovered.filter(proof => known.get(proof.secret) === state);
  const usable = having('UNSPENT');
  const batches: { inputs: Proof[]; amount: number; fee: number }[] = [];
  for (let i = 0; i < usable.length; i += SWAP_PROOF_LIMIT) {
    const inputs = usable.slice(i, i + SWAP_PROOF_LIMIT);
    const fee = wallet.getFeesForProofs(inputs);
    const amount = proofSum(inputs) - fee;
    if (amount > 0) batches.push({ inputs, amount, fee });
  }
  return { wallet, mintKeys, batches, spent: having('SPENT'), total: proofSum(uncovered) };
}

export async function quoteMigration(onProgress?: OnProgress): Promise<MigrationQuote> {
  known.clear();
  await recoverPreparation();
  const { batches, spent, total } = await inspect(onProgress);
  const amount = batches.reduce((sum, batch) => sum + batch.amount, 0);
  const fee = batches.reduce((sum, batch) => sum + batch.fee, 0);
  const alreadySpent = proofSum(spent);
  return { amount, fee, alreadySpent, notMoved: total - amount - fee - alreadySpent };
}

/** Swaps older random proofs for ones the recovery phrase can restore. Safe to repeat after an interruption. */
export async function migrateProofs(maxFee: number, onProgress?: OnProgress): Promise<{ moved: number; alreadySpent: number }> {
  await recoverPreparation();
  const { wallet, mintKeys, batches, spent } = await inspect();
  if (batches.reduce((sum, batch) => sum + batch.fee, 0) > maxFee) throw new Error('The mint fee changed. Check it again.');
  const total = batches.reduce((sum, batch) => sum + batch.inputs.length, 0);
  let moved = 0;
  let done = 0;
  for (const { inputs, amount } of batches) {
    const amounts = decomposeAmount(amount, Object.keys(mintKeys.keys).map(Number));
    const pending = reservePreparation(inputs, amounts, mintKeys, 1, 1, 0);
    await settlePreparation(wallet, pending, false);
    moved += amount;
    done += inputs.length;
    onProgress?.(done, total);
  }
  updateWallet(journal => {
    // The mint will never accept these again, so they were never part of the real balance.
    const gone = new Set(spent.map(proof => proof.secret));
    journal.proofs = journal.proofs.filter(proof => !gone.has(proof.secret));
    const { derivation } = journal;
    if (!derivation?.uncovered) return;
    const held = new Set([...walletSecrets(journal)].map(secretKey));
    derivation.uncovered = derivation.uncovered.filter(key => held.has(key));
    if (!derivation.uncovered.length) delete derivation.uncovered;
  });
  return { moved, alreadySpent: proofSum(spent) };
}
