import { CashuWallet, OutputData, type CashuMint, type MintKeys, type Proof, type SerializedBlindedSignature } from '@cashu/cashu-ts';
import { requireWalletOwner } from './wallet-ownership.js';
import { readWalletJournal, writeWalletJournal, type ClaimPlan, type WalletJournal } from './payment-journal.js';

export async function mintRequest<T>(operation: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([operation, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Mint request timed out; settlement remains pending')), 10_000);
    })]);
  } finally { clearTimeout(timer); }
}

// Public mints limit requests per minute, and a full search needs dozens.
export async function withinRateLimit<T>(request: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try { return await mintRequest(request()); }
    catch (error) {
      if (attempt === 10 || !(error instanceof Error) || !('status' in error) || error.status !== 429) throw error;
      await new Promise(resolve => setTimeout(resolve, 10_000));
    }
  }
}

export function saveOutputs(keys: MintKeys, outputs: OutputData[]): ClaimPlan {
  return { keys, outputs: outputs.map(output => ({
    message: output.blindedMessage, factor: output.blindingFactor.toString(), secret: Array.from(output.secret),
  })) };
}

export function unblind(plan: ClaimPlan, signatures: SerializedBlindedSignature[]): Proof[] {
  if (signatures.length !== plan.outputs.length) throw new Error('Incomplete mint response');
  return plan.outputs.map(({ message, factor, secret }, index) => {
    const signature = signatures[index];
    if (!signature || signature.id !== message.id || signature.amount !== message.amount) throw new Error('Invalid mint signature');
    return new OutputData(message, BigInt(factor), new Uint8Array(secret)).toProof(signature, plan.keys);
  });
}

export async function restoreOutputs(mint: CashuMint, plan: ClaimPlan, inputs: Proof[]): Promise<Proof[] | null> {
  if (plan.conflict) throw new Error('Output already signed for another operation');
  const outputs = plan.outputs.map(output => output.message);
  const restored = await mintRequest(mint.restore({ outputs }));
  if (!restored.outputs.length && !restored.signatures.length) return null;
  if (restored.outputs.length !== outputs.length || restored.signatures.length !== outputs.length) throw new Error('Incomplete mint restoration');
  const byMessage = new Map(restored.outputs.map((output, index) => [output.B_, restored.signatures[index]]));
  const proofs = unblind(plan, outputs.map(output => {
    const signature = byMessage.get(output.B_);
    if (!signature) throw new Error('Missing restored signature');
    return signature;
  }));
  // NUT-09 identifies outputs, not which operation produced them.
  const wallet = new CashuWallet(mint, { unit: 'sat' });
  const states = await mintRequest(wallet.checkProofsStates([...inputs, ...proofs]));
  if (states.length !== inputs.length + proofs.length
    || states.some(({ state }, i) => state !== (i < inputs.length ? 'SPENT' : 'UNSPENT'))) {
    throw new Error('Restored proofs do not confirm settlement');
  }
  return proofs;
}

type CurrentPlan = (journal: WalletJournal) => ClaimPlan | null | undefined;

export async function submitOutputs<T>(plan: ClaimPlan, current: CurrentPlan, submit: () => Promise<T>): Promise<T> {
  requireWalletOwner();
  if (plan.conflict) throw new Error('Output already signed for another operation');
  try {
    return await mintRequest(submit());
  } catch (error) {
    // A later ISSUED quote or SPENT input must not revive an explicitly rejected plan.
    if (error instanceof Error && 'code' in error && error.code === 11003) {
      const journal = readWalletJournal();
      const saved = current(journal);
      if (saved && saved.outputs[0]?.message.B_ === plan.outputs[0]?.message.B_) {
        saved.conflict = true;
        writeWalletJournal(journal);
      }
    }
    throw error;
  }
}

export async function swapOutputs(mint: CashuMint, plan: ClaimPlan, inputs: Proof[], current: CurrentPlan): Promise<Proof[]> {
  const result = await submitOutputs(plan, current, () => mint.swap({
    inputs: inputs.map(({ amount, id, C, secret }) => ({ amount, id, C, secret })),
    outputs: plan.outputs.map(output => output.message),
  }));
  return unblind(plan, result.signatures);
}
