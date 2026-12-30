import { CashuMint, type CashuWallet, type MintKeys, type Proof } from '@cashu/cashu-ts';
import { getMintUrl } from './config.js';
import { allocatePlan } from './output-plan.js';
import { mintRequest, restoreOutputs, swapOutputs } from './mint-outputs.js';
import { readWalletJournal, type PendingPreparation } from './payment-journal.js';
import { getChunkPlan, setChunkPlan, updateWallet } from './wallet-store.js';

export const PREPARATION_PENDING = 'Wallet preparation pending. Reserved funds are unavailable until the mint confirms the swap. Retry from the wallet.';

export function reservePreparation(inputs: Proof[], amounts: number[], keys: MintKeys, chunkSats: number, groupSize: number, chunks: number): PendingPreparation {
  return updateWallet(journal => {
    if (journal.preparation) throw new Error(PREPARATION_PENDING);
    const secrets = new Set(inputs.map(proof => proof.secret));
    const remaining = journal.proofs.filter(proof => !secrets.has(proof.secret));
    if (secrets.size !== inputs.length || remaining.length + inputs.length !== journal.proofs.length) throw new Error('Wallet changed before preparation');
    journal.proofs = remaining;
    const plan = allocatePlan(journal, keys, { ordered: amounts });
    journal.preparation = { mint: getMintUrl(), inputs, plan, chunkSats, groupSize, chunks };
    return journal.preparation;
  });
}

export async function settlePreparation(wallet: CashuWallet, pending: PendingPreparation, recover: boolean): Promise<Proof[]> {
  const { mint, plan, inputs, chunkSats, chunks, groupSize } = pending;
  if (mint !== getMintUrl()) throw new Error(PREPARATION_PENDING);
  const client = new CashuMint(mint);
  const id = plan.outputs[0]?.message.B_;
  let proofs: Proof[];
  try {
    if (recover && plan.conflict) {
      // The mint can never sign this plan, so unspent inputs are safe to release.
      const states = await mintRequest(wallet.checkProofsStates(inputs));
      if (states.length !== inputs.length || states.some(state => state.state !== 'UNSPENT')) throw new Error(PREPARATION_PENDING);
      updateWallet(journal => {
        if (!journal.preparation?.plan.conflict || journal.preparation.plan.outputs[0]?.message.B_ !== id) throw new Error(PREPARATION_PENDING);
        journal.proofs.push(...inputs);
        delete journal.preparation;
      });
      return inputs;
    }
    const restored = recover ? await restoreOutputs(client, plan, inputs) : null;
    if (recover && !restored) {
      const states = await mintRequest(wallet.checkProofsStates(inputs));
      if (states.length !== inputs.length || states.some(state => state.state !== 'UNSPENT')) throw new Error(PREPARATION_PENDING);
      if (readWalletJournal().preparation?.plan.outputs[0]?.message.B_ !== id) throw new Error(PREPARATION_PENDING);
    }
    proofs = restored ?? await swapOutputs(client, plan, inputs, journal => journal.preparation?.plan);
    updateWallet(journal => {
      if (journal.preparation?.plan.conflict || journal.preparation?.plan.outputs[0]?.message.B_ !== id) throw new Error(PREPARATION_PENDING);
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
