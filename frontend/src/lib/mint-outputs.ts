import { OutputData, type CashuMint, type MintKeys, type Proof, type SerializedBlindedSignature } from '@cashu/cashu-ts';
import { requireWalletOwner } from './wallet-ownership.js';
import type { ClaimPlan } from './payment-journal.js';

export async function mintRequest<T>(operation: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([operation, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Mint request timed out; settlement remains pending')), 10_000);
    })]);
  } finally { clearTimeout(timer); }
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

export async function restoreOutputs(mint: CashuMint, plan: ClaimPlan): Promise<Proof[] | null> {
  const outputs = plan.outputs.map(output => output.message);
  const restored = await mintRequest(mint.restore({ outputs }));
  if (!restored.outputs.length && !restored.signatures.length) return null;
  if (restored.outputs.length !== outputs.length || restored.signatures.length !== outputs.length) throw new Error('Incomplete mint restoration');
  const byMessage = new Map(restored.outputs.map((output, index) => [output.B_, restored.signatures[index]]));
  return unblind(plan, outputs.map(output => {
    const signature = byMessage.get(output.B_);
    if (!signature) throw new Error('Missing restored signature');
    return signature;
  }));
}

export async function swapOutputs(mint: CashuMint, plan: ClaimPlan, inputs: Proof[]): Promise<Proof[]> {
  requireWalletOwner();
  const result = await mintRequest(mint.swap({
    inputs: inputs.map(({ amount, id, C, secret }) => ({ amount, id, C, secret })),
    outputs: plan.outputs.map(output => output.message),
  }));
  return unblind(plan, result.signatures);
}
