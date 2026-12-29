import type { MintKeys, Proof, SerializedBlindedMessage } from '@cashu/cashu-ts';

import { LEGACY_MINT_URL, MINT_URL } from './config.js';
import { requireWalletOwner } from './wallet-ownership.js';

export interface ClaimPlan {
  conflict?: true;
  keys: MintKeys;
  outputs: { message: SerializedBlindedMessage; factor: string; secret: number[] }[];
}
export type Receipt =
  | { kind: 'pending'; token: string; plan: ClaimPlan | null }
  | { kind: 'credited'; token: string; amount: number };
export interface OutgoingPayment {
  chunkId: number;
  totalSatsPaid: number;
  pending: { token: string; amount: number; spent?: true } | null;
}
export interface PendingPreparation {
  mint: string;
  inputs: Proof[];
  plan: ClaimPlan;
  chunkSats: number;
  groupSize: number;
  /** Zero when moving proofs to the recovery phrase rather than preparing payments. */
  chunks: number;
}
export interface PendingDeposit {
  mint: string;
  quote: string;
  amount: number;
  plan: ClaimPlan | null;
}
export interface WithdrawalQuote {
  mint: string;
  quote: string;
  amount: number;
  fee_reserve: number;
  inputFee: number;
  expiry: number;
}
export interface PendingWithdrawal extends WithdrawalQuote {
  inputs: Proof[];
  plan: ClaimPlan;
}
export interface DerivationState {
  mint: string;
  words: string;
  /** The user confirmed writing the words down. */
  saved?: true;
  /** Keys (see secretKey) of proofs created before the words existed. The words cannot restore these. */
  uncovered?: string[];
  next: Record<string, number>;
}
type WalletFormat = { version: 1; derivation?: never } | { version: 2; derivation: DerivationState };
export type WalletJournal = WalletFormat & {
  withdrawal?: PendingWithdrawal;
  deposits?: PendingDeposit[];
  preparation?: PendingPreparation;
  proofs: Proof[];
  receipts: Record<string, Receipt>;
  outgoing: Record<string, OutgoingPayment>;
};

const STORAGE_KEY = 'satstreamr_wallet_proofs';
const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const natural = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const strings = (value: unknown): value is Record<string, string> => object(value) && Object.values(value).every(item => typeof item === 'string');
export const supportedKeyset = (id: string) => /^(00[0-9a-f]{14}|01[0-9a-f]{64})$/.test(id);
function derivation(value: unknown): value is DerivationState {
  return object(value) && typeof value.mint === 'string' && typeof value.words === 'string'
    && /^([a-z]+ ){11}[a-z]+$/.test(value.words) && (value.saved === undefined || value.saved === true)
    && (value.uncovered === undefined || (Array.isArray(value.uncovered) && value.uncovered.every(secret => typeof secret === 'string'))) && object(value.next)
    && Object.entries(value.next).every(([id, next]) => supportedKeyset(id) && natural(next) && next <= 2 ** 31);
}
function proof(value: unknown): value is Proof {
  return object(value) && natural(value.amount) && value.amount > 0 && typeof value.secret === 'string'
    && typeof value.C === 'string' && typeof value.id === 'string'
    && (value.witness === undefined || typeof value.witness === 'string')
    && (value.dleq === undefined || (object(value.dleq) && typeof value.dleq.e === 'string' && typeof value.dleq.s === 'string' && (value.dleq.r === undefined || typeof value.dleq.r === 'string')));
}
function plan(value: unknown, blank = false): value is ClaimPlan {
  return object(value) && (value.conflict === undefined || value.conflict === true)
    && object(value.keys) && typeof value.keys.id === 'string' && typeof value.keys.unit === 'string'
    && strings(value.keys.keys) && Array.isArray(value.outputs) && value.outputs.length > 0 && value.outputs.every(output =>
      object(output) && object(output.message) && natural(output.message.amount) && (blank ? output.message.amount === 0 : output.message.amount > 0)
      && typeof output.message.id === 'string' && typeof output.message.B_ === 'string'
      && typeof output.factor === 'string' && /^\d+$/.test(output.factor)
      && Array.isArray(output.secret) && output.secret.length > 0 && output.secret.every(byte => natural(byte) && byte < 256));
}
function withdrawal(value: unknown): value is PendingWithdrawal {
  return object(value) && typeof value.mint === 'string' && typeof value.quote === 'string' && !!value.quote
    && natural(value.amount) && value.amount > 0 && natural(value.fee_reserve) && natural(value.inputFee)
    && natural(value.expiry) && Array.isArray(value.inputs) && value.inputs.length > 0 && value.inputs.every(proof)
    && plan(value.plan, true);
}
function deposit(value: unknown): value is PendingDeposit {
  return object(value) && typeof value.mint === 'string' && typeof value.quote === 'string' && value.quote.length > 0
    && natural(value.amount) && value.amount > 0 && (value.plan === null || (plan(value.plan)
      && value.plan.outputs.reduce((sum, output) => sum + output.message.amount, 0) === value.amount));
}
function preparation(value: unknown): value is PendingPreparation {
  return object(value) && typeof value.mint === 'string' && Array.isArray(value.inputs)
    && value.inputs.length > 0 && value.inputs.every(proof) && plan(value.plan)
    && natural(value.chunkSats) && value.chunkSats > 0 && natural(value.groupSize) && value.groupSize > 0
    && natural(value.chunks) && value.groupSize * value.chunks <= value.plan.outputs.length;
}
function receipt(value: unknown): value is Receipt {
  return object(value) && typeof value.token === 'string' && (
    (value.kind === 'pending' && (value.plan === null || plan(value.plan)))
    || (value.kind === 'credited' && natural(value.amount)));
}
function outgoing(value: unknown): value is OutgoingPayment {
  return object(value) && natural(value.chunkId) && natural(value.totalSatsPaid) && (value.pending === null
    || (object(value.pending) && typeof value.pending.token === 'string' && natural(value.pending.amount) && value.pending.amount > 0
      && (value.pending.spent === undefined || value.pending.spent === true)));
}

function receipts(value: unknown): value is Record<string, Receipt> {
  return object(value) && Object.values(value).every(receipt);
}
function outgoingPayments(value: unknown): value is Record<string, OutgoingPayment> {
  return object(value) && Object.values(value).every(outgoing);
}

export function readWalletJournal(): WalletJournal {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (raw === null) return { version: 1, proofs: [], receipts: {}, outgoing: {} };
  let value: unknown;
  try { value = JSON.parse(raw.replaceAll(LEGACY_MINT_URL, MINT_URL)); }
  catch { throw new Error('Invalid wallet journal JSON. Stored funds have not been overwritten.'); }
  if (Array.isArray(value) && value.every(proof)) return { version: 1, proofs: value, receipts: {}, outgoing: {} };
  if (object(value) && Array.isArray(value.proofs) && value.proofs.every(proof)
    && receipts(value.receipts) && outgoingPayments(value.outgoing)
    && (value.withdrawal === undefined || withdrawal(value.withdrawal))
    && (value.deposits === undefined || (Array.isArray(value.deposits) && value.deposits.every(deposit)))
    && (value.preparation === undefined || preparation(value.preparation))) {
    const data = { proofs: value.proofs, receipts: value.receipts, outgoing: value.outgoing,
      ...(value.withdrawal ? { withdrawal: value.withdrawal } : {}),
      ...(value.deposits ? { deposits: value.deposits } : {}),
      ...(value.preparation ? { preparation: value.preparation } : {}) };
    if (value.version === 1 && value.derivation === undefined) return { version: 1, ...data };
    if (value.version === 2 && derivation(value.derivation)) return { version: 2, derivation: value.derivation, ...data };
  }
  throw new Error('Invalid wallet journal. Payments are disabled; stored funds have not been overwritten.');
}

export function writeWalletJournal(journal: WalletJournal): void {
  requireWalletOwner();
  localStorage.setItem(STORAGE_KEY, JSON.stringify(journal));
}

export function paymentKey(mint: string, sessionId: string, chunkId?: number): string {
  return JSON.stringify([mint, sessionId, ...(chunkId === undefined ? [] : [chunkId])]);
}
