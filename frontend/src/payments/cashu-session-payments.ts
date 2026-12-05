import { getDecodedToken, getEncodedToken } from '@cashu/cashu-ts';
import { buildWallet, checkTokenState, claimProofs, getMeltQuote, meltSpendLimit, meltTokens, preSplitProofs } from '../lib/cashu-wallet.js';
import { addProofs, getBalance, getProofs, onBalanceChange, setProofs, takeChunk } from '../lib/wallet-store.js';
import { getMintUrl } from '../lib/config.js';
import { PaymentScheduler } from '../lib/payment-scheduler.js';
import type { ReceiptCallbacks, SessionReceiver, SessionSender, SessionWallet } from './session-payments.js';
export { MintMismatchError, assertSameMint as validateCashuSessionMint } from '../lib/mint-guard.js';

/** Cashu composition: shared session callers never select proofs or encode tokens. */
export function createCashuSender(): SessionSender {
  const mintUrl = getMintUrl();
  return {
    getBalance,
    onBalanceChange,
    prepare: amount => preSplitProofs(amount, getBalance()),
    createSession: (transport, options) => new PaymentScheduler(transport, {
      getBalance,
      preparePayment: amount => {
        const proofs = takeChunk(amount);
        return getEncodedToken({ mint: mintUrl, proofs, unit: 'sat' });
      },
    }, options),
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
  type Result = { kind: 'credited'; amount: number } | { kind: 'failed'; reason: string };
  type Receipt = { token: string; attempt: Promise<Result> | null; notified: boolean };
  let receipts = new Map<number, Receipt>();

  async function claim(encodedToken: string): Promise<Result> {
    let proofs: ReturnType<typeof getDecodedToken>['proofs'];
    try { proofs = getDecodedToken(encodedToken).proofs; }
    catch (error) { return { kind: 'failed', reason: `decode_error: ${error instanceof Error ? error.message : String(error)}` }; }
    try {
      const state = await checkTokenState(proofs);
      if (state === 'spent') return { kind: 'failed', reason: 'double_spend' };
    } catch (error) {
      return { kind: 'failed', reason: `state_check_error: ${error instanceof Error ? error.message : String(error)}` };
    }
    try {
      const { newProofs } = await claimProofs(proofs);
      addProofs(newProofs);
      return { kind: 'credited', amount: newProofs.reduce((sum, proof) => sum + proof.amount, 0) };
    } catch (error) {
      return { kind: 'failed', reason: error instanceof Error ? error.message : String(error) };
    }
  }

  function reply(message: Parameters<ReceiptCallbacks['sendMessage']>[0]): void {
    try { callbacks.sendMessage(message); }
    catch { /* Credit is already committed. A retransmission will repeat the ACK on the current channel. */ }
  }

  return {
    reset() { receipts = new Map(); },
    async receive(chunkId, encodedToken) {
      if (!Number.isSafeInteger(chunkId) || chunkId < 0) return;
      let receipt = receipts.get(chunkId);
      if (receipt && receipt.token !== encodedToken) {
        reply({ type: 'payment_nack', chunkId, reason: 'conflicting_chunk_token' });
        return;
      }
      if (!receipt) {
        receipt = { token: encodedToken, attempt: null, notified: false };
        receipts.set(chunkId, receipt);
      }
      receipt.attempt ??= claim(encodedToken);
      const result = await receipt.attempt;
      if (result.kind === 'credited') {
        if (!receipt.notified) {
          receipt.notified = true;
          callbacks.onReceived(result.amount);
        }
        reply({ type: 'payment_ack', chunkId });
        callbacks.onReady();
      } else {
        receipt.attempt = null;
        reply({ type: 'payment_nack', chunkId, reason: result.reason });
      }
    },
  };
}
