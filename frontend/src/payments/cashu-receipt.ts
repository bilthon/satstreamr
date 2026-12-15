import { CashuMint, OutputData, getDecodedToken, type Proof } from '@cashu/cashu-ts';
import { buildWallet } from '../lib/cashu-wallet.js';
import { getMintUrl } from '../lib/config.js';
import { readWalletJournal, writeWalletJournal, type ClaimPlan } from '../lib/payment-journal.js';
import { updateWallet } from '../lib/wallet-store.js';
import { assertSameMint } from '../lib/mint-guard.js';

async function mintRequest<T>(operation: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([operation, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Mint request timed out; settlement remains pending')), 10_000);
    })]);
  } finally { clearTimeout(timer); }
}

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
  let proofs: Proof[] | null = null;
  if (plan) {
    const outputs = plan.outputs.map(output => new OutputData(output.message, BigInt(output.factor), new Uint8Array(output.secret)));
    const restored = await mintRequest(mint.restore({ outputs: outputs.map(output => output.blindedMessage) }));
    if (restored.outputs.length > 0) {
      if (restored.outputs.length !== outputs.length || restored.signatures.length !== outputs.length) throw new Error('Incomplete mint restoration');
      const keys = plan.keys;
      proofs = outputs.map(output => {
        const index = restored.outputs.findIndex(item => item.B_ === output.blindedMessage.B_);
        const signature = restored.signatures[index];
        if (!signature || signature.id !== output.blindedMessage.id || signature.amount !== output.blindedMessage.amount) throw new Error('Invalid restored signature');
        return output.toProof(signature, keys);
      });
    }
  }
  if (!proofs) {
    const { wallet, mintKeys } = await mintRequest(buildWallet());
    const states = await mintRequest(wallet.checkProofsStates(inputs));
    if (states.length !== inputs.length || states.some(state => state.state !== 'UNSPENT')) throw new Error('Payment state unresolved; no replacement payment will be sent');
    if (!plan) {
      const amount = inputs.reduce((sum, proof) => sum + proof.amount, 0) - wallet.getFeesForProofs(inputs);
      if (amount <= 0) throw new Error('Payment cannot cover mint fee');
      plan = {
        keys: mintKeys,
        outputs: OutputData.createRandomData(amount, mintKeys).map(output => ({
          message: output.blindedMessage, factor: output.blindingFactor.toString(), secret: Array.from(output.secret),
        })),
      };
      const journal = readWalletJournal();
      journal.receipts[key] = { kind: 'pending', token, plan };
      writeWalletJournal(journal);
    }
    const outputs = plan.outputs.map(output => new OutputData(output.message, BigInt(output.factor), new Uint8Array(output.secret)));
    const result = await mintRequest(mint.swap({
      inputs: inputs.map(({ amount, id, C, secret }) => ({ amount, id, C, secret })),
      outputs: outputs.map(output => output.blindedMessage),
    }));
    if (result.signatures.length !== outputs.length) throw new Error('Incomplete mint response');
    const keys = plan.keys;
    proofs = outputs.map((output, index) => {
      const signature = result.signatures[index];
      if (!signature || signature.id !== output.blindedMessage.id || signature.amount !== output.blindedMessage.amount) throw new Error('Invalid mint signature');
      return output.toProof(signature, keys);
    });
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
