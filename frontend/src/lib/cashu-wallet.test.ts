import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { preSplitProofs, recoverPreparation } from './cashu-wallet.js';
import { getBalance, getChunkPlan, getProofs, setProofs } from './wallet-store.js';
import { readWalletJournal } from './payment-journal.js';

vi.mock('./wallet-ownership.js', () => ({ requireWalletOwner: vi.fn() }));

type Message = { amount: number; id: string; B_: string };
const sdk = vi.hoisted(() => ({ swap: vi.fn(), restore: vi.fn(), states: vi.fn(), fee: 0 }));
vi.mock('@cashu/cashu-ts', () => ({
  CashuMint: class { swap = sdk.swap; restore = sdk.restore; },
  CashuWallet: class {
    keysets = [{ active: true, unit: 'sat', id: 'key' }];
    loadMint = async () => {};
    getKeys = async () => ({ id: 'key', unit: 'sat', keys: { 1: 'pub', 2: 'pub', 4: 'pub', 8: 'pub' } });
    getFeesForProofs = () => sdk.fee;
    checkProofsStates = sdk.states;
  },
  OutputData: class {
    constructor(public blindedMessage: Message, public blindingFactor: bigint, public secret: Uint8Array) {}
    static createSingleRandomData(amount: number, id: string) {
      return new this({ amount, id, B_: crypto.randomUUID() }, 1n, new Uint8Array([amount]));
    }
    toProof(signature: Message) { return proof(signature.amount, this.blindedMessage.B_); }
  },
}));
const proof = (amount: number, secret: string) => ({ amount, id: 'key', secret, C: 'point' });
const signatures = (outputs: Message[]) => outputs.map(({ amount, id }) => ({ amount, id, C_: 'signature' }));
let storage: Map<string, string>;
beforeEach(() => {
  storage = new Map();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
  sdk.fee = 0;
  sdk.swap.mockReset().mockImplementation(async ({ outputs }: { outputs: Message[] }) => ({ signatures: signatures(outputs) }));
  sdk.restore.mockReset().mockResolvedValue({ outputs: [], signatures: [] });
  sdk.states.mockReset().mockResolvedValue([{ state: 'UNSPENT' }]);
  setProofs([proof(10, 'input')]);
});
afterEach(() => vi.unstubAllGlobals());

it.each([[2, 0, 5], [3, 0, 3], [2, 1, 4]])('prepares exact %i-sat groups with a %i-sat fee and preserves change', async (amount, fee, count) => {
  sdk.fee = fee;
  expect(await preSplitProofs(amount, 10)).toBe(count);
  expect(getBalance()).toBe(10 - fee);
  expect(getChunkPlan().groups.map(group => group.reduce((sum, p) => sum + p.amount, 0))).toEqual(Array(count).fill(amount));
  expect(readWalletJournal().preparation).toBeUndefined();
});
it('skips preparation for exact proofs', async () => {
  setProofs([proof(2, 'a'), proof(2, 'b')]);
  expect(await preSplitProofs(2, 4)).toBe(2);
  expect(sdk.swap).not.toHaveBeenCalled();
});
it('rejects a budget below one chunk before reservation', async () => {
  await expect(preSplitProofs(10, 5)).rejects.toThrow('Insufficient balance');
  expect(getBalance()).toBe(10);
});
it('does not submit a swap if reservation cannot be persisted', async () => {
  vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('quota'); });
  await expect(preSplitProofs(3, 10)).rejects.toThrow('quota');
  expect(sdk.swap).not.toHaveBeenCalled();
  expect(getBalance()).toBe(10);
});
it.each(['lost response', 'local write failure'])('restores the original outputs once after %s', async failure => {
  sdk.swap.mockImplementationOnce(async ({ outputs }: { outputs: Message[] }) => {
    expect(getBalance()).toBe(0);
    const reversed = [...outputs].reverse();
    sdk.restore.mockResolvedValue({ outputs: reversed, signatures: signatures(reversed) });
    if (failure === 'lost response') throw new Error('offline');
    vi.spyOn(localStorage, 'setItem').mockImplementationOnce(() => { throw new Error('quota'); });
    return { signatures: signatures(outputs) };
  });
  await expect(preSplitProofs(3, 10)).rejects.toThrow('pending');
  expect(getBalance()).toBe(0);
  await recoverPreparation();
  await recoverPreparation();
  expect(getBalance()).toBe(10);
  expect(getChunkPlan().groups).toHaveLength(3);
  expect(sdk.swap).toHaveBeenCalledOnce();
  expect(sdk.restore).toHaveBeenCalledOnce();
  expect(getProofs().some(p => p.secret === 'input')).toBe(false);
});
it.each(['SPENT', 'PENDING'])('keeps %s inputs reserved when no signatures can be restored', async state => {
  sdk.swap.mockRejectedValueOnce(new Error('lost response'));
  await expect(preSplitProofs(3, 10)).rejects.toThrow('pending');
  sdk.states.mockResolvedValue([{ state }]);
  await expect(recoverPreparation()).rejects.toThrow('pending');
  expect(getBalance()).toBe(0);
  expect(sdk.swap).toHaveBeenCalledOnce();
});
it('retries only the identical swap if all inputs remain unspent', async () => {
  sdk.swap.mockRejectedValueOnce(new Error('offline'));
  await expect(preSplitProofs(3, 10)).rejects.toThrow('pending');
  await recoverPreparation();
  expect(sdk.swap.mock.calls[1]).toEqual(sdk.swap.mock.calls[0]);
  expect(getBalance()).toBe(10);
});
it('keeps partial or mismatched signatures pending without accepting a short tail', async () => {
  sdk.swap.mockResolvedValue({ signatures: [] });
  await expect(preSplitProofs(3, 10)).rejects.toThrow('pending');
  sdk.restore.mockResolvedValue({ outputs: [{ B_: 'unexpected' }], signatures: [{}] });
  await expect(recoverPreparation()).rejects.toThrow('pending');
  expect(getBalance()).toBe(0);
  expect(getChunkPlan().groups).toHaveLength(0);
  expect(sdk.swap).toHaveBeenCalledOnce();
});
