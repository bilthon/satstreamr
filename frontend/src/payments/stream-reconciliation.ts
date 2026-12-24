import { getDecodedToken, type Proof } from '@cashu/cashu-ts';
import { buildWallet } from '../lib/cashu-wallet.js';
import { getMintUrl } from '../lib/config.js';
import { assertSameMint } from '../lib/mint-guard.js';
import { mintRequest } from '../lib/mint-outputs.js';
import { paymentKey, readWalletJournal } from '../lib/payment-journal.js';
import { requireWalletOwner } from '../lib/wallet-ownership.js';
import { updateWallet } from '../lib/wallet-store.js';
import { settleReceipt } from './cashu-receipt.js';
import type { StreamPayment } from './home-wallet.js';

interface Operation {
  key: string;
  token: string;
  summary: StreamPayment;
}

function decode(token: string) {
  const { mint, unit, proofs }: { mint: string; unit?: string; proofs: Proof[] } = getDecodedToken(token);
  if ((unit !== undefined && unit !== 'sat') || !proofs.length
    || proofs.some(p => !Number.isSafeInteger(p.amount) || p.amount <= 0)) throw new Error('Invalid payment');
  return { mint, proofs, amount: proofs.reduce((sum, p) => sum + p.amount, 0) };
}

function operations(): Operation[] {
  const { outgoing, receipts } = readWalletJournal();
  const result: Operation[] = [];
  function add(key: string, token: string, sent?: { chunkId: number; amount: number; spent: boolean }): void {
    const summary: StreamPayment = {
      session: 'unknown', chunkId: sent?.chunkId ?? 0, direction: sent ? 'Outgoing' : 'Incoming',
      amount: sent?.amount ?? null, status: 'unresolved',
    };
    result.push({ key, token, summary });
    try {
      const parts: unknown = JSON.parse(key);
      if (!Array.isArray(parts) || parts.length !== (sent ? 2 : 3) || typeof parts[1] !== 'string') return;
      if (/^[a-f0-9]{6}$/i.test(parts[1])) summary.session = parts[1];
      if (!sent) {
        if (!Number.isSafeInteger(parts[2]) || parts[2] < 0) return;
        summary.chunkId = parts[2];
        summary.amount = decode(token).amount;
      }
      if (parts[0] !== getMintUrl()) { summary.status = 'otherMint'; return; }
      if (key !== paymentKey(getMintUrl(), parts[1], sent ? undefined : summary.chunkId)) return;
      summary.status = sent?.spent ? 'spent' : 'pending';
    } catch { /* Keep malformed records without exposing token or parser errors. */ }
  }
  for (const [key, record] of Object.entries(outgoing)) {
    if (record.pending) add(key, record.pending.token, {
      chunkId: record.chunkId, amount: record.pending.amount, spent: record.pending.spent === true,
    });
  }
  for (const [key, record] of Object.entries(receipts)) {
    if (record.kind === 'pending') add(key, record.token);
  }
  return result;
}

export function listStreamPayments(): StreamPayment[] {
  return operations().map(item => item.summary);
}

async function checkOutgoing({ key, token, summary }: Operation): Promise<StreamPayment['status']> {
  const { mint, proofs, amount } = decode(token);
  assertSameMint(mint);
  if (amount !== summary.amount) return 'unresolved';
  const { wallet } = await mintRequest(buildWallet());
  const states = await mintRequest(wallet.checkProofsStates(proofs));
  if (states.length !== proofs.length) return 'unresolved';
  if (states.every(s => s.state === 'UNSPENT')) return 'unspent';
  if (!states.every(s => s.state === 'SPENT')) return 'unresolved';
  // A spent token is not a peer ACK. Keep the token and counters for a possible rejoin.
  updateWallet(journal => {
    const current = journal.outgoing[key];
    if (current?.chunkId !== summary.chunkId || current.pending?.token !== token) throw new Error('Payment changed');
    current.pending.spent = true;
  });
  return 'spent';
}

async function reconcile(): Promise<StreamPayment[]> {
  const items = operations();
  for (const item of items) {
    const { key, token, summary } = item;
    if (summary.status !== 'pending') continue;
    try {
      requireWalletOwner();
      if (summary.direction === 'Outgoing') summary.status = await checkOutgoing(item);
      else {
        const receipt = await settleReceipt(key, token);
        summary.amount = receipt.amount;
        summary.status = 'credited';
      }
    } catch { summary.status = 'unresolved'; }
  }
  return items.map(item => item.summary);
}

let attempt: Promise<StreamPayment[]> | undefined;
export function checkStreamPayments(): Promise<StreamPayment[]> {
  return attempt ??= reconcile().finally(() => { attempt = undefined; });
}
