import { getDecodedToken, getEncodedToken } from '@cashu/cashu-ts';
import { buildWallet, getMeltQuote, meltSpendLimit, meltTokens, preSplitProofs } from '../lib/cashu-wallet.js';
import { getBalance, getProofs, getChunkPlan, onBalanceChange, setProofs, updateWallet } from '../lib/wallet-store.js';
import { getMintUrl } from '../lib/config.js';
import { PaymentScheduler } from '../lib/payment-scheduler.js';
import type { ReceiptCallbacks, SessionReceiver, SessionSender, SessionWallet } from './session-payments.js';
import { paymentKey, readWalletJournal } from '../lib/payment-journal.js';
import { settleReceipt } from './cashu-receipt.js';
export { MintMismatchError, assertSameMint as validateCashuSessionMint } from '../lib/mint-guard.js';

/** Cashu composition: shared session callers never select proofs or encode tokens. */
export function createCashuSender(): SessionSender {
  const mintUrl = getMintUrl();
  return {
    getBalance,
    hasPendingPreparation: () => readWalletJournal().preparation !== undefined,
    hasPendingPayment: sessionId => readWalletJournal().outgoing[paymentKey(mintUrl, sessionId)]?.pending != null,
    onBalanceChange,
    prepare: amount => preSplitProofs(amount, getBalance()),
    createSession(transport, options) {
      const key = paymentKey(mintUrl, options.sessionId);
      const saved = readWalletJournal().outgoing[key];
      if (saved?.pending && saved.pending.amount !== options.chunkSats) throw new Error('Pending payment does not match the session rate');
      if (saved) options.onStateChange?.({ chunkId: saved.chunkId, totalSatsPaid: saved.totalSatsPaid });
      return new PaymentScheduler(transport, {
        getBalance,
        getPendingPayment: () => readWalletJournal().outgoing[key]?.pending?.token ?? null,
        confirmPayment(chunkId) {
          updateWallet(journal => {
            const payment = journal.outgoing[key];
            if (!payment?.pending || payment.chunkId !== chunkId) throw new Error('No matching pending payment');
            payment.totalSatsPaid += payment.pending.amount;
            payment.chunkId++;
            payment.pending = null;
          });
        },
        preparePayment(amount) {
          const plan = getChunkPlan();
          const proofs = plan.amount === amount ? plan.groups[0] : undefined;
          if (!proofs || proofs.reduce((sum, proof) => sum + proof.amount, 0) !== amount) throw new Error('No prepared payment');
          const token = getEncodedToken({ mint: mintUrl, proofs, unit: 'sat' });
          const secrets = new Set(proofs.map(proof => proof.secret));
          updateWallet(journal => {
            const payment = journal.outgoing[key] ?? { chunkId: options.initialChunkId ?? 0, totalSatsPaid: options.initialTotalSatsPaid ?? 0, pending: null };
            if (payment.pending) throw new Error('Previous payment remains unresolved');
            journal.proofs = journal.proofs.filter(proof => !secrets.has(proof.secret));
            journal.outgoing[key] = { ...payment, pending: { token, amount } };
          });
          return token;
        },
      }, { ...options, ...(saved ? { initialChunkId: saved.chunkId, initialTotalSatsPaid: saved.totalSatsPaid } : {}) });
    },
  };
}

/** The snapshot and quote closures keep proofs and quote IDs out of session UI. */
export function createCashuWallet(): SessionWallet {
  return {
    async estimateReceiptFee() {
      const { feePpk } = await buildWallet();
      return feePpk === 0 ? 0 : Math.max(1, Math.ceil(feePpk / 1000));
    },
    createCashOut() {
      const proofs = getProofs();
      const balance = proofs.reduce((sum, proof) => sum + proof.amount, 0);
      return {
        hasFunds: proofs.length > 0,
        balance,
        async explain() {
          const { wallet } = await buildWallet();
          return meltSpendLimit(balance, wallet.getFeesForProofs(proofs));
        },
        async quote(invoice) {
          const quote = await getMeltQuote(invoice, proofs);
          const totalNeeded = quote.amount + quote.fee_reserve + quote.inputFee;
          const proofTotal = proofs.reduce((sum, proof) => sum + proof.amount, 0);
          if (proofTotal < totalNeeded) {
            throw new Error(
              `Insufficient proofs — have ${proofTotal}, need ${totalNeeded} (${quote.amount} + ${quote.fee_reserve} fee + ${quote.inputFee} input fee).`,
            );
          }
          return {
            amount: quote.amount,
            feeReserve: quote.fee_reserve,
            inputFee: quote.inputFee,
            async pay() {
              const result = await meltTokens(invoice, quote.quote, proofs);
              const changeSats = result.paid
                ? result.change.reduce((sum, proof) => sum + proof.amount, 0)
                : 0;
              if (result.paid) {
                const spent = new Set(proofs.map(proof => proof.secret));
                const kept = getProofs().filter(proof => !spent.has(proof.secret));
                setProofs([...kept, ...result.change]);
              }
              return { paid: result.paid, changeSats };
            },
          };
        },
      };
    },
  };
}

export function createCashuReceiver(callbacks: ReceiptCallbacks): SessionReceiver {
  type Result = { kind: 'credited'; amount: number; newlyCredited: boolean } | { kind: 'failed'; reason: string; retryable: boolean };
  type Receipt = { token: string; attempt: Promise<Result> | null; notified: boolean };
  let receipts = new Map<number, Receipt>();
  let sessionId: string | null = null;

  async function claim(key: string, encodedToken: string): Promise<Result> {
    try { getDecodedToken(encodedToken); }
    catch { return { kind: 'failed', reason: 'invalid_token', retryable: false }; }
    try {
      return { kind: 'credited', ...await settleReceipt(key, encodedToken) };
    } catch (error) {
      const conflict = error instanceof Error && error.message === 'conflicting_chunk_token';
      return { kind: 'failed', reason: conflict ? 'conflicting_chunk_token' : 'Mint settlement pending. Retrying the same payment.', retryable: !conflict };
    }
  }

  function reply(message: Parameters<ReceiptCallbacks['sendMessage']>[0]): void {
    try { callbacks.sendMessage(message); }
    catch { /* Credit is already committed. A retransmission will repeat the ACK on the current channel. */ }
  }

  return {
    reset(id) {
      if (sessionId === id) return;
      sessionId = id;
      receipts = new Map();
      const prefix = paymentKey(getMintUrl(), id).slice(0, -1) + ',';
      const credited = Object.entries(readWalletJournal().receipts).filter(([key, value]) => key.startsWith(prefix) && value.kind === 'credited');
      callbacks.onRestored?.(credited.reduce((sum, [, value]) => sum + (value.kind === 'credited' ? value.amount : 0), 0), credited.length);
    },
    async receive(chunkId, encodedToken) {
      if (sessionId === null || !Number.isSafeInteger(chunkId) || chunkId < 0) return;
      let receipt = receipts.get(chunkId);
      if (receipt && receipt.token !== encodedToken) {
        reply({ type: 'payment_nack', chunkId, reason: 'conflicting_chunk_token' });
        return;
      }
      if (!receipt) {
        receipt = { token: encodedToken, attempt: null, notified: false };
        receipts.set(chunkId, receipt);
      }
      receipt.attempt ??= claim(paymentKey(getMintUrl(), sessionId, chunkId), encodedToken);
      const result = await receipt.attempt;
      if (result.kind === 'credited') {
        if (!receipt.notified) {
          receipt.notified = true;
          if (result.newlyCredited) callbacks.onReceived(result.amount);
        }
        reply({ type: 'payment_ack', chunkId });
        callbacks.onReady();
      } else {
        receipt.attempt = null;
        reply({ type: result.retryable ? 'payment_pending' : 'payment_nack', chunkId, reason: result.reason });
      }
    },
  };
}
