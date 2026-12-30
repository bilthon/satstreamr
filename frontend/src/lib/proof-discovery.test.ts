import { beforeEach, expect, it, vi } from 'vitest';
import { generateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { discoverProofs } from './proof-discovery.js';

const active = '0011111111111111';
const retired = '0022222222222222';
const phrase = generateMnemonic(wordlist, 128);
const sdk = vi.hoisted(() => ({ keysets: vi.fn(), restore: vi.fn(), states: vi.fn(), mint: vi.fn() }));
vi.mock('./config.js', () => ({ getMintUrl: sdk.mint }));
vi.mock('@cashu/cashu-ts', () => ({
  CashuMint: class {
    getKeySets = sdk.keysets;
    restore = sdk.restore;
    async getKeys(id: string) { return { keysets: [{ id, unit: 'sat', keys: { 1: 'key' } }] }; }
  },
  CashuWallet: class {
    constructor(public mint: unknown) {}
    checkProofsStates = sdk.states;
  },
  OutputData: class {
    static createDeterministicData(_: number, __: Uint8Array, start: number, keys: { id: string }, split: number[]) {
      return split.map((_, i) => ({
        blindedMessage: { B_: String(start + i), amount: 0, id: keys.id },
        toProof: () => ({ id: keys.id, amount: 1 }),
      }));
    }
  },
}));

const empty = { outputs: [], signatures: [] };
function reply(id: string, ...indices: number[]) {
  return {
    outputs: indices.map(i => ({ B_: String(i), id, amount: 1 })),
    signatures: indices.map(() => ({ id, amount: 1 })),
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  sdk.mint.mockReturnValue('http://127.0.0.1:13338');
  sdk.keysets.mockResolvedValue({ keysets: [
    { id: active, active: true, unit: 'sat' }, { id: retired, active: false, unit: 'sat' }, { id: 'other', unit: 'usd' },
  ] });
  sdk.restore.mockResolvedValue(empty);
});

it.each([1199, 1200])('discovers a deposit starting at counter %i without a journal', async start => {
  for (let i = 0; i < 11; i++) sdk.restore.mockResolvedValueOnce(empty);
  sdk.restore.mockResolvedValueOnce(start === 1199 ? reply(active, 1199) : empty)
    .mockResolvedValueOnce(reply(active, start + 2, start + 1, ...(start === 1200 ? [start] : [])));
  sdk.states.mockImplementation(async proofs => proofs.map(() => ({ state: 'UNSPENT' })));
  const result = await discoverProofs(phrase);
  expect(result.findings.map(f => f.counter).sort((a, b) => a - b)).toEqual([start, start + 1, start + 2]);
  expect(result.endExclusive).toEqual({ [active]: start + 3 + 2000, [retired]: 2000 });
});

it('counts spent and pending signatures, resetting the gap independently per keyset', async () => {
  sdk.restore.mockResolvedValueOnce(reply(active, 50, 0)).mockResolvedValueOnce(reply(active, 151))
    .mockResolvedValueOnce(empty).mockResolvedValueOnce(empty).mockResolvedValueOnce(reply(retired, 0));
  sdk.states.mockResolvedValueOnce([{ state: 'SPENT' }, { state: 'UNSPENT' }])
    .mockResolvedValueOnce([{ state: 'PENDING' }]).mockResolvedValueOnce([{ state: 'SPENT' }]);
  const result = await discoverProofs(phrase, { gapLimit: 101 });
  expect(result.endExclusive).toEqual({ [active]: 253, [retired]: 102 });
});

it.each([0, -1, 0.5, Infinity, NaN, 2 ** 31 + 1])('rejects invalid gap %s before network access', async gapLimit => {
  await expect(discoverProofs(phrase, { gapLimit })).rejects.toThrow('range');
  expect(sdk.keysets).not.toHaveBeenCalled();
});

it('searches past three empty batches, matches out-of-order signatures and includes retired counter zero', async () => {
  sdk.restore.mockResolvedValueOnce(empty).mockResolvedValueOnce(empty).mockResolvedValueOnce(empty)
    .mockResolvedValueOnce(reply(active, 302, 300)).mockResolvedValueOnce(reply(retired, 0));
  sdk.states.mockResolvedValueOnce([{ state: 'PENDING' }, { state: 'SPENT' }]).mockResolvedValueOnce([{ state: 'UNSPENT' }]);
  const result = await discoverProofs(phrase, { start: 0, count: 303 });
  expect(result.keysets).toEqual([active, retired]);
  expect(result.findings.map(f => [f.counter, f.state])).toEqual([[302, 'PENDING'], [300, 'SPENT'], [0, 'UNSPENT']]);
  expect(sdk.restore).toHaveBeenCalledTimes(8);
});

it('can extend coverage without treating an empty range as proof of zero funds', async () => {
  const result = await discoverProofs(phrase, { start: 1200, count: 2 });
  expect(result).toMatchObject({ start: 1200, endExclusive: { [active]: 1202, [retired]: 1202 }, findings: [] });
  expect(sdk.restore.mock.calls[0]?.[0].outputs.map((o: { B_: string }) => o.B_)).toEqual(['1200', '1201']);
  expect(sdk.states).not.toHaveBeenCalled();
});

it.each([
  reply(active, 0, 0), reply(active, 99), reply(retired, 0), { ...reply(active, 0), signatures: [] },
  { ...reply(active, 0), signatures: [{ id: active, amount: 2 }] },
])('rejects mismatched or duplicate restoration data %#', async response => {
  sdk.restore.mockResolvedValueOnce(response);
  await expect(discoverProofs(phrase, { start: 0, count: 2 })).rejects.toThrow('interrupted');
  expect(sdk.states).not.toHaveBeenCalled();
});

it.each([{ states: [] }, { states: [{ state: 'UNKNOWN' }] }])('rejects missing or unknown proof states %#', async ({ states }) => {
  sdk.restore.mockResolvedValueOnce(reply(active, 0));
  sdk.states.mockResolvedValueOnce(states);
  await expect(discoverProofs(phrase)).rejects.toThrow('interrupted');
});

it('discards partial results and masks SDK errors before an independent retry', async () => {
  sdk.restore.mockResolvedValueOnce(reply(active, 0)).mockRejectedValueOnce(new Error('sensitive response'));
  sdk.states.mockResolvedValueOnce([{ state: 'UNSPENT' }]);
  await expect(discoverProofs(phrase)).rejects.toThrow(/^Search interrupted\. Nothing was changed\. Check your connection and try again\.$/);
  expect((await discoverProofs(phrase)).findings).toEqual([]);
});

it('rejects invalid words and invalid ranges before network access', async () => {
  await expect(discoverProofs('invalid')).rejects.toThrow('phrase');
  await expect(discoverProofs(phrase, { start: 2 ** 31 - 1, count: 2 })).rejects.toThrow('range');
  expect(sdk.keysets).not.toHaveBeenCalled();
});

it('does not omit unsupported historical sat keysets', async () => {
  sdk.keysets.mockResolvedValue({ keysets: [{ id: '02' + 'aa'.repeat(32), unit: 'sat', active: false }] });
  await expect(discoverProofs(phrase)).rejects.toThrow('interrupted');
  expect(sdk.restore).not.toHaveBeenCalled();
});

it('waits and continues when the mint limits the request rate', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    sdk.restore.mockRejectedValueOnce(Object.assign(new Error(), { status: 429 })).mockResolvedValueOnce(reply(active, 0));
    sdk.states.mockResolvedValueOnce([{ state: 'UNSPENT' }]);
    const search = discoverProofs(phrase, { gapLimit: 1 });
    while (!sdk.restore.mock.calls.length) await new Promise(resolve => setImmediate(resolve));
    await vi.advanceTimersByTimeAsync(9_999);
    expect(sdk.restore).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect((await search).findings).toHaveLength(1);
  } finally { vi.useRealTimers(); }
});
