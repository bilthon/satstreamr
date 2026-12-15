import { CashuMint, OutputData, type CashuWallet, type MintKeys, type Proof } from '@cashu/cashu-ts';
import { getMintUrl } from './config.js';
import { mintRequest, restoreOutputs, saveOutputs, swapOutputs } from './mint-outputs.js';
import { readWalletJournal, type PendingPreparation } from './payment-journal.js';
import { getChunkPlan, setChunkPlan, updateWallet } from './wallet-store.js';

export const PREPARATION_PENDING = 'Wallet preparation pending. Reserved funds are unavailable until the mint confirms the swap. Retry from the wallet.';

export function reservePreparation(inputs: Proof[], amounts: number[], keys: MintKeys, chunkSats: number, groupSize: number, chunks: number): PendingPreparation {
  const outputs = amounts.map(amount => OutputData.createSingleRandomData(amount, keys.id));
  const pending = { mint: getMintUrl(), inputs, plan: saveOutputs(keys, outputs), chunkSats, groupSize, chunks };
  updateWallet(journal => {
    if (journal.preparation) throw new Error(PREPARATION_PENDING);
    const secrets = new Set(inputs.map(proof => proof.secret));
    const remaining = journal.proofs.filter(proof => !secrets.has(proof.secret));
    if (secrets.size !== inputs.length || remaining.length + inputs.length !== journal.proofs.length) throw new Error('Wallet changed before preparation');
    journal.proofs = remaining;
    journal.preparation = pending;
  });
  return pending;
}

export async function settlePreparation(wallet: CashuWallet, pending: PendingPreparation, recover: boolean): Promise<Proof[]> {
  const { mint, plan, inputs, chunkSats, chunks, groupSize } = pending;
  if (mint !== getMintUrl()) throw new Error(PREPARATION_PENDING);
  const client = new CashuMint(mint);
  const id = plan.outputs[0]?.message.B_;
  let proofs: Proof[];
  try {
    const restored = recover ? await restoreOutputs(client, plan) : null;
    if (recover && !restored) {
      const states = await mintRequest(wallet.checkProofsStates(inputs));
      if (states.length !== inputs.length || states.some(state => state.state !== 'UNSPENT')) throw new Error(PREPARATION_PENDING);
      if (readWalletJournal().preparation?.plan.outputs[0]?.message.B_ !== id) throw new Error(PREPARATION_PENDING);
    }
    proofs = restored ?? await swapOutputs(client, plan, inputs);
    updateWallet(journal => {
      if (journal.preparation?.plan.outputs[0]?.message.B_ !== id) throw new Error(PREPARATION_PENDING);
      journal.proofs.push(...proofs);
      delete journal.preparation;
    });
  } catch { throw new Error(PREPARATION_PENDING); }

  const existing = getChunkPlan();
  const groups = existing.amount === chunkSats ? existing.groups : [];
  for (let i = 0; i < chunks; i++) {
    const group = proofs.slice(i * groupSize, (i + 1) * groupSize);
    if (group.reduce((sum, proof) => sum + proof.amount, 0) !== chunkSats) throw new Error('Invalid prepared payment amount');
    groups.push(group);
  }
  setChunkPlan(chunkSats, groups);
  return proofs.slice(chunks * groupSize);
}
