import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { checkMintQuote, mintProofsFromQuote, recoverDeposits, requestMintQuote } from './deposit.js';
import { getBalance, setProofs } from './wallet-store.js';
import { readWalletJournal } from './payment-journal.js';

vi.mock('./wallet-ownership.js', () => ({ requireWalletOwner: vi.fn() }));

const sdk = vi.hoisted(() => ({ mint: vi.fn(), restore: vi.fn(), states: vi.fn() }));
vi.mock('@cashu/cashu-ts', () => ({
  CashuMint: class { mint = sdk.mint; restore = sdk.restore; },
  CashuWallet: class { checkProofsStates = sdk.states; },
  OutputData: class {
    constructor(public blindedMessage: { amount: number; id: string; B_: string }, public blindingFactor: bigint, public secret: Uint8Array) {}
    static createRandomData(amount: number) {
      return [new this({ amount, id: 'key', B_: crypto.randomUUID() }, 1n, new Uint8Array([1]))];
    }
    toProof() { return { amount: this.blindedMessage.amount, id: 'key', secret: this.blindedMessage.B_, C: 'point' }; }
  },
}));
vi.mock('./cashu-wallet.js', () => ({ buildWallet: async () => ({ mintKeys: { id: 'key', unit: 'sat', keys: { 8: 'pub' } } }) }));
const mint = 'https://mint.test';
const fetchMock = vi.fn();
const signatures = [{ amount: 8, id: 'key', C_: 'signature' }];
function status(state: string) { fetchMock.mockImplementation(async () => Response.json({ state })); }
async function invoice(quote = 'quote') {
  fetchMock.mockResolvedValueOnce(Response.json({ quote, request: 'lnbcrt-test' }));
  return requestMintQuote(8);
}
function savedOutputs() {
  const plan = readWalletJournal().deposits?.[0]?.plan;
  if (!plan) throw new Error('Missing deposit recovery plan');
  return plan.outputs.map(output => output.message);
}

beforeEach(() => {
  vi.stubEnv('VITE_MINT_URL', mint);
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
  vi.stubGlobal('fetch', fetchMock.mockReset());
  status('PAID');
  sdk.states.mockReset().mockResolvedValue([{ state: 'UNSPENT' }]);
  sdk.mint.mockReset().mockResolvedValue({ signatures });
  sdk.restore.mockReset().mockResolvedValue({ outputs: [], signatures: [] });
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.useRealTimers(); });

it('persists the quote before returning the invoice, without storing the invoice itself', async () => {
  expect(await invoice()).toEqual({ quote: 'quote', invoice: 'lnbcrt-test' });
  expect(fetchMock).toHaveBeenCalledWith(`${mint}/v1/mint/quote/bolt11`, expect.objectContaining({ method: 'POST', body: JSON.stringify({ amount: 8, unit: 'sat' }) }));
  expect(readWalletJournal().deposits).toEqual([{ mint, quote: 'quote', amount: 8, plan: null }]);
});
it('does not return an invoice if quote persistence fails', async () => {
  vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('quota'); });
  await expect(invoice()).rejects.toThrow();
  expect(sdk.mint).not.toHaveBeenCalled();
});
it.each(['UNPAID', 'PENDING', 'ISSUED', 'UNKNOWN'])('does not issue new outputs for a %s quote', async state => {
  await invoice(); status(state);
  await recoverDeposits();
  expect(sdk.mint).not.toHaveBeenCalled();
  expect(getBalance()).toBe(0);
  expect(readWalletJournal().deposits).toHaveLength(1);
});
it('accepts legacy paid only when no explicit quote state contradicts it', async () => {
  fetchMock.mockResolvedValueOnce(Response.json({ paid: true })).mockResolvedValueOnce(Response.json({ paid: true, state: 'UNPAID' }));
  expect((await checkMintQuote('q/a')).paid).toBe(true);
  expect(fetchMock).toHaveBeenCalledWith(`${mint}/v1/mint/quote/bolt11/q%2Fa`, { cache: 'no-store' });
  expect((await checkMintQuote('q')).paid).toBe(false);
});
it('rejects inconsistent mint responses before displaying an invoice or issuing tokens', async () => {
  fetchMock.mockResolvedValueOnce(Response.json({ quote: 'q', request: 'lnbcrt-test', amount: 9 }));
  await expect(requestMintQuote(8)).rejects.toThrow('Unexpected deposit terms');
  expect(readWalletJournal().deposits).toBeUndefined();
  await invoice();
  fetchMock.mockResolvedValueOnce(Response.json({ state: 'PAID', quote: 'other' }));
  await recoverDeposits();
  expect(sdk.mint).not.toHaveBeenCalled();
  expect(readWalletJournal().deposits).toHaveLength(1);
});
it('retains recovery data after an issuance timeout and ignores late results', async () => {
  vi.useFakeTimers();
  await invoice();
  let finish!: (value: { signatures: typeof signatures }) => void;
  sdk.mint.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const attempt = recoverDeposits();
  await vi.advanceTimersByTimeAsync(10_000);
  await attempt;
  expect(getBalance()).toBe(0);
  sdk.restore.mockResolvedValue({ outputs: savedOutputs(), signatures });
  status('ISSUED');
  await recoverDeposits();
  finish({ signatures });
  await vi.advanceTimersByTimeAsync(1);
  expect(getBalance()).toBe(8);
  expect(sdk.mint).toHaveBeenCalledOnce();
});
it('does not echo mint error bodies or quote IDs in user errors', async () => {
  fetchMock.mockResolvedValueOnce(new Response('private', { status: 400 }));
  await expect(checkMintQuote('secret')).rejects.toThrow(/^checkMintQuote failed: HTTP 400$/);
});
it('shares concurrent settlement, credits only once, and does not recreate spent funds', async () => {
  await invoice();
  await Promise.all([recoverDeposits(), mintProofsFromQuote('quote', 8), recoverDeposits()]);
  expect(getBalance()).toBe(8);
  expect(sdk.mint).toHaveBeenCalledOnce();
  setProofs([]);
  await recoverDeposits();
  expect(getBalance()).toBe(0);
  expect(sdk.mint).toHaveBeenCalledOnce();
});
it('does not mint when the output plan cannot be persisted', async () => {
  await invoice();
  vi.spyOn(localStorage, 'setItem').mockImplementationOnce(() => { throw new Error('quota'); });
  await recoverDeposits();
  expect(sdk.mint).not.toHaveBeenCalled();
  expect(readWalletJournal().deposits?.[0]?.plan).toBeNull();
  await recoverDeposits();
  expect(getBalance()).toBe(8);
});
it.each(['lost response', 'local credit failure'])('restores an issued deposit after %s', async failure => {
  await invoice();
  sdk.mint.mockImplementationOnce(async () => {
    sdk.restore.mockResolvedValue({ outputs: savedOutputs(), signatures });
    if (failure === 'lost response') throw new Error('lost');
    vi.spyOn(localStorage, 'setItem').mockImplementationOnce(() => { throw new Error('quota'); });
    return { signatures };
  });
  await expect(mintProofsFromQuote('quote', 8)).rejects.toThrow('Deposit not yet credited');
  expect(getBalance()).toBe(0);
  status('ISSUED');
  await recoverDeposits(); await recoverDeposits();
  expect(getBalance()).toBe(8);
  expect(sdk.mint).toHaveBeenCalledOnce();
  expect(sdk.restore).toHaveBeenCalledOnce();
});
it.each([
  ['PAID', 'UNSPENT'], ['ISSUED', 'SPENT'], ['ISSUED', 'PENDING'], ['ISSUED', 'missing'],
])('does not credit a matching signature with quote %s and proof %s', async (quote, state) => {
  await invoice();
  sdk.mint.mockRejectedValueOnce(new Error('lost reply'));
  await recoverDeposits();
  const before = readWalletJournal();
  sdk.restore.mockResolvedValue({ outputs: savedOutputs(), signatures });
  sdk.states.mockResolvedValue(state === 'missing' ? [] : [{ state }]);
  status(quote);
  await recoverDeposits();
  expect(readWalletJournal()).toEqual(before);
  expect(sdk.mint).toHaveBeenCalledOnce();
});
it('remembers an explicit duplicate output even if a different plan later issues the quote', async () => {
  await invoice();
  sdk.mint.mockRejectedValue(Object.assign(new Error(), { code: 11003 }));
  await recoverDeposits();
  sdk.restore.mockResolvedValue({ outputs: savedOutputs(), signatures });
  status('ISSUED');
  await recoverDeposits();
  expect(getBalance()).toBe(0);
  expect(readWalletJournal().deposits).toHaveLength(1);
  expect(sdk.mint).toHaveBeenCalledTimes(3);
});
it('reuses the saved outputs only while the quote is paid and not issued', async () => {
  await invoice();
  sdk.mint.mockRejectedValueOnce(new Error('offline'));
  await recoverDeposits();
  status('ISSUED'); await recoverDeposits();
  expect(sdk.mint).toHaveBeenCalledOnce();
  status('PAID'); await recoverDeposits();
  expect(sdk.mint.mock.calls[1]).toEqual(sdk.mint.mock.calls[0]);
  expect(getBalance()).toBe(8);
});
it('keeps invalid signatures pending without credit or replacement issuance', async () => {
  await invoice();
  sdk.mint.mockResolvedValue({ signatures: [] });
  await recoverDeposits();
  sdk.restore.mockResolvedValue({ outputs: savedOutputs(), signatures: [{ amount: 4, id: 'key' }] });
  await recoverDeposits();
  expect(getBalance()).toBe(0);
  expect(sdk.mint).toHaveBeenCalledOnce();
  expect(readWalletJournal().deposits).toHaveLength(1);
});
it('recovers independent quotes without blocking on an earlier unpaid one', async () => {
  await invoice('first'); await invoice('second');
  fetchMock.mockResolvedValueOnce(Response.json({ state: 'UNPAID' }));
  await recoverDeposits();
  expect(getBalance()).toBe(8);
  expect(readWalletJournal().deposits?.map(item => item.quote)).toEqual(['first']);
});
it('does not send saved quotes or outputs to another mint', async () => {
  await invoice(); fetchMock.mockClear(); vi.stubEnv('VITE_MINT_URL', 'https://other.test');
  await recoverDeposits();
  expect(fetchMock).not.toHaveBeenCalled();
  expect(sdk.mint).not.toHaveBeenCalled();
  expect(sdk.restore).not.toHaveBeenCalled();
});
it('issues a paid deposit with new outputs after the mint rejects reused ones', async () => {
  await invoice();
  sdk.mint.mockRejectedValueOnce(Object.assign(new Error(), { code: 11003 }));
  await mintProofsFromQuote('quote', 8);
  expect(getBalance()).toBe(8);
  expect(sdk.mint).toHaveBeenCalledTimes(2);
  expect(sdk.mint.mock.calls[1]![0].outputs[0].B_).not.toBe(sdk.mint.mock.calls[0]![0].outputs[0].B_);
  expect(sdk.mint.mock.calls[1]![0].quote).toBe('quote');
});
it('stops after repeated collisions and keeps the quote', async () => {
  await invoice();
  sdk.mint.mockRejectedValue(Object.assign(new Error(), { code: 11003 }));
  await recoverDeposits();
  expect(sdk.mint).toHaveBeenCalledTimes(3);
  expect(readWalletJournal().deposits).toHaveLength(1);
});
