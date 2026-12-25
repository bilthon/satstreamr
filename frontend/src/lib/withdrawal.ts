import { CashuMint, type Proof } from '@cashu/cashu-ts';
import { buildWallet, WITHDRAWAL_PENDING } from './cashu-wallet.js';
import { getMintUrl } from './config.js';
import { allocatePlan } from './output-plan.js';
import { mintRequest, unblind } from './mint-outputs.js';
import { readWalletJournal, type PendingWithdrawal, type WithdrawalQuote } from './payment-journal.js';
import { requireWalletOwner } from './wallet-ownership.js';
import { updateWallet } from './wallet-store.js';

type Status = Awaited<ReturnType<CashuMint['checkMeltQuote']>>;
const sum = (proofs: Proof[]) => proofs.reduce((total, proof) => total + proof.amount, 0);
let busy = false;

async function paidChange(pending: PendingWithdrawal, status: Status): Promise<Proof[]> {
  const { mint, plan, inputs, amount, inputFee, fee_reserve } = pending;
  const max = sum(inputs) - amount - inputFee;
  let signatures = status.change ?? [];
  if (!signatures.length && max > 0) {
    const restored = await mintRequest(new CashuMint(mint).restore({ outputs: plan.outputs.map(o => o.message) }));
    const count = restored.outputs.length;
    if (count !== restored.signatures.length || count > plan.outputs.length || (!count && !status.change)) {
      throw new Error(WITHDRAWAL_PENDING);
    }
    const byMessage = new Map(restored.outputs.map((o, i) => [o.B_, restored.signatures[i]]));
    signatures = plan.outputs.slice(0, count).map(o => {
      const signature = byMessage.get(o.message.B_);
      if (!signature) throw new Error(WITHDRAWAL_PENDING);
      return signature;
    });
  }
  // NUT-08 assigns denominations to the first N blank outputs in order.
  const outputs = signatures.map(({ amount }, i) => {
    const blank = plan.outputs[i];
    if (!blank || !Number.isSafeInteger(amount) || amount <= 0 || !plan.keys.keys[amount]) throw new Error(WITHDRAWAL_PENDING);
    return { ...blank, message: { ...blank.message, amount } };
  });
  const change = unblind({ keys: plan.keys, outputs }, signatures);
  if (sum(change) > max || sum(change) < max - fee_reserve) throw new Error(WITHDRAWAL_PENDING);
  return change;
}

async function unpaidInputs(pending: PendingWithdrawal, status: Status): Promise<Proof[]> {
  const { expiry, mint, inputs } = pending;
  // A delayed POST can still spend the inputs of a live unpaid quote.
  if (status.state !== 'UNPAID' || !expiry || expiry !== status.expiry || Date.now() <= expiry * 1000
    || status.payment_preimage || status.change?.length || getMintUrl() !== mint) throw new Error(WITHDRAWAL_PENDING);
  const { wallet } = await mintRequest(buildWallet());
  const states = await mintRequest(wallet.checkProofsStates(inputs));
  if (states.length !== inputs.length || states.some(s => s.state !== 'UNSPENT')) throw new Error(WITHDRAWAL_PENDING);
  return inputs;
}

async function settle(pending: PendingWithdrawal, status: Status) {
  const { mint, quote, amount, plan, fee_reserve } = pending;
  if (status.quote !== quote || status.amount !== amount || status.fee_reserve !== fee_reserve
    || (status.unit !== undefined && status.unit !== 'sat')) throw new Error(WITHDRAWAL_PENDING);
  const paid = status.state === 'PAID';
  const credit = paid ? await paidChange(pending, status) : await unpaidInputs(pending, status);
  updateWallet(journal => {
    const current = journal.withdrawal;
    if (!current || current.quote !== quote || current.mint !== mint
      || current.plan.outputs[0]?.message.B_ !== plan.outputs[0]?.message.B_) throw new Error(WITHDRAWAL_PENDING);
    journal.proofs.push(...credit);
    delete journal.withdrawal;
  });
  return { paid, changeSats: paid ? sum(credit) : 0 };
}

export async function payWithdrawal(terms: WithdrawalQuote, inputs: Proof[]) {
  if (busy || readWalletJournal().withdrawal) throw new Error(WITHDRAWAL_PENDING);
  busy = true;
  try {
    const { mint, quote, amount, expiry } = terms;
    const { wallet, mintKeys } = await mintRequest(buildWallet());
    const inputFee = wallet.getFeesForProofs(inputs);
    const excess = sum(inputs) - amount;
    if (mint !== getMintUrl() || (expiry && expiry * 1000 <= Date.now()) || !Number.isSafeInteger(inputFee)
      || inputFee < 0 || excess < terms.fee_reserve + inputFee) throw new Error('Invalid withdrawal terms');
    const count = Math.max(1, Math.ceil(Math.log2(excess)));
    const pending = updateWallet(journal => {
      const selected = new Set(inputs.map(p => p.secret));
      const kept = journal.proofs.filter(p => !selected.has(p.secret));
      if (journal.withdrawal || selected.size !== inputs.length || journal.proofs.length - kept.length !== inputs.length) {
        throw new Error(WITHDRAWAL_PENDING);
      }
      journal.proofs = kept;
      const plan = allocatePlan(journal, mintKeys, { blanks: count });
      if (plan.outputs.length !== count || plan.outputs.some(o => o.message.amount !== 0)) throw new Error('Missing change outputs');
      journal.withdrawal = { ...terms, inputs, plan, inputFee };
      return journal.withdrawal;
    });
    requireWalletOwner();
    const status = await mintRequest(new CashuMint(mint).melt({ quote,
      inputs: inputs.map(({ amount, id, secret, C }) => ({ amount, id, secret, C })),
      outputs: pending.plan.outputs.map(o => o.message),
    }));
    return await settle(pending, status);
  } catch {
    throw new Error(readWalletJournal().withdrawal ? WITHDRAWAL_PENDING : 'Could not prepare withdrawal. No payment submitted.');
  } finally { busy = false; }
}

export async function recoverWithdrawal() {
  const pending = readWalletJournal().withdrawal;
  if (!pending || busy || pending.mint !== getMintUrl()) throw new Error(WITHDRAWAL_PENDING);
  busy = true;
  try {
    const status = await mintRequest(new CashuMint(pending.mint).checkMeltQuote(pending.quote));
    return await settle(pending, status);
  } catch { throw new Error(WITHDRAWAL_PENDING); }
  finally { busy = false; }
}
