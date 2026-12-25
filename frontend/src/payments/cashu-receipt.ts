import { CashuMint, getDecodedToken, type Proof } from '@cashu/cashu-ts';
import { buildWallet } from '../lib/cashu-wallet.js';
import { getMintUrl } from '../lib/config.js';
import { readWalletJournal, writeWalletJournal, type ClaimPlan } from '../lib/payment-journal.js';
import { updateWallet } from '../lib/wallet-store.js';
import { assertSameMint } from '../lib/mint-guard.js';
import { allocatePlan } from '../lib/output-plan.js';
import { mintRequest, restoreOutputs, swapOutputs } from '../lib/mint-outputs.js';

export async function settleReceipt(key: string, token: string): Promise<{ amount: number; newlyCredited: boolean }> {
  let receipt = readWalletJournal().receipts[key];
  if (receipt && receipt.token !== token) throw new Error('conflicting_chunk_token');
  if (receipt?.kind === 'credited') return { amount: receipt.amount, newlyCredited: false };
  const decoded = getDecodedToken(token);
  assertSameMint(decoded.mint);
  if (decoded.unit !== undefined && decoded.unit !== 'sat') throw new Error('Unsupported token unit');
  const inputs: Proof[] = decoded.proofs;
  if (!inputs.length) throw new Error('Empty payment');
  if (!receipt) {
    receipt = { kind: 'pending', token, plan: null };
    const journal = readWalletJournal();
    journal.receipts[key] = receipt;
    writeWalletJournal(journal);
  }

  const mint = new CashuMint(getMintUrl());
  let plan: ClaimPlan | null = receipt.plan;
  let proofs = plan ? await restoreOutputs(mint, plan) : null;
  if (!proofs) {
    const { wallet, mintKeys } = await mintRequest(buildWallet());
    const states = await mintRequest(wallet.checkProofsStates(inputs));
    if (states.length !== inputs.length || states.some(state => state.state !== 'UNSPENT')) throw new Error('Payment state unresolved; no replacement payment will be sent');
    if (!plan) {
      const amount = inputs.reduce((sum, proof) => sum + proof.amount, 0) - wallet.getFeesForProofs(inputs);
      if (amount <= 0) throw new Error('Payment cannot cover mint fee');
      const journal = readWalletJournal();
      const current = journal.receipts[key];
      if (current?.kind !== 'pending' || current.token !== token) throw new Error('Receipt changed');
      current.plan ??= allocatePlan(journal, mintKeys, { amount });
      plan = current.plan;
      writeWalletJournal(journal);
    }
    proofs = await swapOutputs(mint, plan, inputs);
  }
  const amount = proofs.reduce((sum, proof) => sum + proof.amount, 0);
  const received = proofs;
  let newlyCredited = false;
  updateWallet(journal => {
    if (journal.receipts[key]?.kind === 'credited') return;
    journal.proofs.push(...received);
    journal.receipts[key] = { kind: 'credited', token, amount };
    newlyCredited = true;
  });
  return { amount, newlyCredited };
}
