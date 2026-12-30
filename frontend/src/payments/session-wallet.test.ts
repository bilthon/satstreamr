import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCashuWallet } from './cashu-session-payments.js';
import { addProofs, getBalance, getProofs, setProofs } from '../lib/wallet-store.js';
import { readWalletJournal } from '../lib/payment-journal.js';
import { recoverWithdrawal } from '../lib/withdrawal.js';

vi.mock('../lib/wallet-ownership.js', () => ({ requireWalletOwner: vi.fn() }));

const sdk = vi.hoisted(() => ({ quote: vi.fn(), melt: vi.fn(), check: vi.fn(), states: vi.fn(), restore: vi.fn(), load: vi.fn(), feePpk: 500 }));
const proof = (amount: number) => ({ amount, id: 'key', secret: `secret-${amount}`, C: 'point' });
vi.mock('@cashu/cashu-ts', () => ({
  getEncodedToken: vi.fn(), getDecodedToken: vi.fn(),
  CashuMint: class { melt = sdk.melt; checkMeltQuote = sdk.check; restore = sdk.restore; },
  OutputData: class {
    static createRandomData(_: number, __: unknown, split: number[]) {
      return split.map((amount, i) => ({ blindedMessage: { amount, id: 'key', B_: `b${i}` }, blindingFactor: 1n, secret: [i] }));
    }
    toProof(signature: { amount: number }) { return proof(signature.amount); }
  },
  CashuWallet: class {
    keysets = [{ active: true, unit: 'sat', id: 'key', input_fee_ppk: sdk.feePpk }];
    loadMint = sdk.load;
    getKeys = async () => ({ id: 'key', unit: 'sat', keys: { 2: 'point', 8: 'point' } });
    getFeesForProofs = () => 1;
    createMeltQuote = sdk.quote;
    checkProofsStates = sdk.states;
  },
}));
const terms = { quote: 'quote-id', amount: 10, fee_reserve: 2, request: 'invoice', unit: 'sat', state: 'UNPAID', expiry: 2_000_000_000 };
const paid = { ...terms, state: 'PAID', change: [{ id: 'key', amount: 8 }] };
const cashOut = () => createCashuWallet().createCashOut();

beforeEach(() => {
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  });
  vi.useFakeTimers();
  vi.setSystemTime((terms.expiry - 60) * 1000);
  sdk.feePpk = 500;
  sdk.load.mockReset().mockResolvedValue(undefined);
  sdk.quote.mockReset().mockResolvedValue(terms);
  sdk.melt.mockReset().mockResolvedValue(paid);
  sdk.check.mockReset().mockResolvedValue(paid);
  sdk.states.mockReset().mockResolvedValue([{ state: 'UNSPENT' }]);
  sdk.restore.mockReset();
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('session wallet', () => {
  it('rejects unaffordable quotes before reservation', async () => {
    setProofs([proof(12)]);
    await expect(cashOut().quote('invoice')).rejects.toThrow('Insufficient proofs — have 12, need 13 (10 + 2 fee + 1 input fee).');
    expect(getBalance()).toBe(12);
    expect(sdk.melt).not.toHaveBeenCalled();
  });
  it('captures empty readiness without picking up later deposits', () => {
    const snapshot = cashOut();
    addProofs([proof(20)]);
    expect(snapshot.hasFunds).toBe(false);
    expect(cashOut().hasFunds).toBe(true);
    expect(sdk.quote).not.toHaveBeenCalled();
  });
  it.each([[0, 0], [1, 1], [1000, 1], [1001, 2]])('estimates receipt fee for %s ppk', async (ppk, fee) => {
    sdk.feePpk = ppk;
    expect(await createCashuWallet().estimateReceiptFee()).toBe(fee);
    expect(getBalance()).toBe(0);
  });
  it('propagates fee lookup failure without changing wallet funds', async () => {
    sdk.load.mockRejectedValue(new Error('mint offline'));
    await expect(createCashuWallet().estimateReceiptFee()).rejects.toThrow('mint offline');
    expect(getBalance()).toBe(0);
  });
  it('explains the melt fee and lightning reserve for the captured balance', async () => {
    setProofs([proof(14)]);
    expect(await cashOut().explain()).toEqual({ balance: 14, inputFee: 1, lightningBuffer: 2, maxAmount: 11 });
  });
  it('uses the original quote once and keeps later deposits', async () => {
    setProofs([proof(20)]);
    const snapshot = cashOut();
    addProofs([proof(5)]);
    const quote = await snapshot.quote('invoice');
    expect(quote).toMatchObject({ amount: 10, feeReserve: 2, inputFee: 1 });
    expect(await quote.pay()).toEqual({ paid: true, changeSats: 8 });
    await expect(quote.pay()).rejects.toThrow();
    expect(sdk.quote).toHaveBeenCalledOnce();
    expect(sdk.melt).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ quote: terms.quote, inputs: [proof(20)] }));
    expect(getProofs()).toEqual([proof(5), proof(8)]);
  });
  it('settles explicit zero change when fees consume the reserve', async () => {
    setProofs([proof(13)]);
    sdk.melt.mockResolvedValue({ ...paid, change: [] });
    sdk.restore.mockResolvedValue({ outputs: [], signatures: [] });
    expect(await (await cashOut().quote('invoice')).pay()).toEqual({ paid: true, changeSats: 0 });
    expect(readWalletJournal().withdrawal).toBeUndefined();
    expect(getBalance()).toBe(0);
  });
  it('does not expose remote quote errors or reserve funds on failure', async () => {
    setProofs([proof(20)]);
    sdk.quote.mockRejectedValue(new Error('private'));
    await expect(cashOut().quote('invoice')).rejects.toThrow('Failed to get withdrawal quote.');
    expect(getBalance()).toBe(20);
  });
  it.each([{ ...terms, state: 'PENDING' }, terms, { ...paid, quote: 'other' }, { ...paid, change: [{ id: 'key', amount: 2 }] }, { ...paid, change: [{ id: 'wrong', amount: 8 }] }])('keeps ambiguous responses reserved until confirmed', async status => {
    setProofs([proof(20)]);
    sdk.melt.mockResolvedValue(status);
    const quote = await cashOut().quote('invoice');
    await expect(quote.pay()).rejects.toThrow('Withdrawal pending');
    expect(getBalance()).toBe(0);
    await expect(cashOut().quote('invoice')).rejects.toThrow('Withdrawal pending');
    expect(await recoverWithdrawal()).toEqual({ paid: true, changeSats: 8 });
    await expect(recoverWithdrawal()).rejects.toThrow();
    expect(getBalance()).toBe(8);
    expect(sdk.melt).toHaveBeenCalledOnce();
    expect(sdk.quote).toHaveBeenCalledOnce();
  });
  it('restores change after timeout and ignores a late response', async () => {
    setProofs([proof(20)]);
    let finish!: (status: typeof paid) => void;
    sdk.melt.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    const quote = await cashOut().quote('invoice');
    const pending = expect(quote.pay()).rejects.toThrow('Withdrawal pending');
    await vi.advanceTimersByTimeAsync(10_000);
    await pending;
    sdk.check.mockResolvedValue({ ...paid, change: undefined });
    sdk.restore.mockResolvedValue({ outputs: [{ B_: 'b0' }], signatures: paid.change });
    await recoverWithdrawal();
    finish(paid);
    await vi.advanceTimersByTimeAsync(1);
    expect(getBalance()).toBe(8);
    expect(sdk.melt).toHaveBeenCalledOnce();
  });
  it('requires expired UNPAID and every input UNSPENT to release the reservation', async () => {
    setProofs([proof(20)]);
    sdk.melt.mockRejectedValue(new Error('offline'));
    await expect((await cashOut().quote('invoice')).pay()).rejects.toThrow('Withdrawal pending');
    sdk.check.mockResolvedValue(terms);
    await expect(recoverWithdrawal()).rejects.toThrow();
    vi.setSystemTime((terms.expiry + 1) * 1000);
    for (const states of [[], [{ state: 'PENDING' }], [{ state: 'SPENT' }]]) {
      sdk.states.mockResolvedValueOnce(states);
      await expect(recoverWithdrawal()).rejects.toThrow();
      expect(getBalance()).toBe(0);
    }
    expect(await recoverWithdrawal()).toEqual({ paid: false, changeSats: 0 });
    expect(getBalance()).toBe(20);
    expect(sdk.melt).toHaveBeenCalledOnce();
  });
});
