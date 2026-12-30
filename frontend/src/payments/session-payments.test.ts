import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { createCashuReceiver, createCashuSender, validateCashuSessionMint } from './cashu-session-payments.js';
import { checkStreamPayments, listStreamPayments } from './stream-reconciliation.js';
import { getBalance, getProofs, onBalanceChange, setProofs, updateWallet } from '../lib/wallet-store.js';
import { getMintUrl } from '../lib/config.js';
import { paymentKey, readWalletJournal } from '../lib/payment-journal.js';
import type { DataChannelMessage } from '../types/data-channel.js';

vi.mock('../lib/wallet-ownership.js', () => ({ requireWalletOwner: vi.fn() }));

const sdk = vi.hoisted(() => ({ decode: vi.fn(), states: vi.fn(), claim: vi.fn(), restore: vi.fn() }));
vi.mock('@cashu/cashu-ts', () => ({
  getDecodedToken: sdk.decode,
  getEncodedToken: vi.fn(() => 'encoded'),
  CashuMint: class { swap = sdk.claim; restore = sdk.restore; },
  OutputData: class {
    constructor(public blindedMessage: { amount: number; id: string; B_: string }, public blindingFactor: bigint, public secret: Uint8Array) {}
    toProof(signature: { amount: number }) { return { ...proof(signature.amount), secret: this.blindedMessage.B_ }; }
    static createSingleRandomData(amount: number) {
      return new this({ amount, id: 'key', B_: crypto.randomUUID() }, 1n, new Uint8Array([amount]));
    }
    static createRandomData(amount: number) {
      return [new this({ amount, id: 'key', B_: `blinded-${amount}` }, 1n, new Uint8Array([amount]))];
    }
  },
  CashuWallet: class {
    keysets = [{ active: true, unit: 'sat', id: 'key' }];
    loadMint = async () => {};
    getKeys = async () => ({
      id: 'key',
      unit: 'sat',
      keys: Object.fromEntries([1, 2, 4, 8, 16, 32, 64].map((amount) => [amount, 'pub'])),
    });
    getFeesForProofs = () => 1;
    checkProofsStates = sdk.states;
  },
}));

const proof = (amount: number, secret = `secret-${amount}`) => ({ amount, id: 'key', secret, C: 'point' });

beforeEach(() => {
  const storage = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
  sdk.decode.mockReset().mockReturnValue({ mint: getMintUrl(), proofs: [proof(10)] });
  sdk.claim.mockReset().mockResolvedValue({ signatures: [{ amount: 9, id: 'key', C_: 'signature' }] });
  sdk.restore.mockReset().mockResolvedValue({ outputs: [], signatures: [] });
  sdk.states.mockReset().mockResolvedValue([{ state: 'UNSPENT' }]);
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

function setup() {
  const events: string[] = [];
  const sent: DataChannelMessage[] = [];
  let received = 0;
  const receiver = createCashuReceiver({
    sendMessage: message => { sent.push(message); events.push(message.type); },
    onReceived: amount => { received += amount; events.push(`received:${amount}`); },
    onReady: () => events.push('ready'),
  });
  receiver.reset('session');
  return { receiver, events, sent, received: () => received };
}

describe('wallet reconciliation without a room', () => {
  const sent = () => paymentKey(getMintUrl(), 'a1b2c3');
  function reserve() {
    updateWallet(journal => {
      journal.outgoing[sent()] = { chunkId: 4, totalSatsPaid: 40, pending: { token: 'private-payment', amount: 10 } };
    });
  }

  it.each([
    { states: ['UNSPENT'], status: 'unspent' }, { states: ['PENDING'], status: 'unresolved' },
    { states: [], status: 'unresolved' }, { states: ['SPENT', 'UNSPENT'], status: 'unresolved' },
  ])('keeps $states reserved without minting or refunding', async ({ states, status }) => {
    reserve();
    if (states.length === 2) sdk.decode.mockReturnValue({ mint: getMintUrl(), proofs: [proof(8), proof(2)] });
    sdk.states.mockResolvedValue(states.map(state => ({ state })));
    const before = readWalletJournal();
    expect(await checkStreamPayments()).toEqual([{ session: 'a1b2c3', direction: 'Outgoing', chunkId: 4, amount: 10, status }]);
    expect(readWalletJournal()).toEqual(before);
    expect(getBalance()).toBe(0);
    expect(sdk.claim).not.toHaveBeenCalled();
  });

  it('records spent evidence once without manufacturing an ACK or changing totals', async () => {
    reserve();
    sdk.states.mockResolvedValue([{ state: 'SPENT' }]);
    await Promise.all([checkStreamPayments(), checkStreamPayments()]);
    expect(await checkStreamPayments()).toEqual(listStreamPayments());
    expect(listStreamPayments()[0]?.status).toBe('spent');
    expect(sdk.states).toHaveBeenCalledOnce();
    expect(readWalletJournal().outgoing[sent()]).toEqual({ chunkId: 4, totalSatsPaid: 40,
      pending: { token: 'private-payment', amount: 10, spent: true } });
    expect(getBalance()).toBe(0);
    const sendMessage = vi.fn();
    let receive: (message: DataChannelMessage) => void = () => {};
    const loop = createCashuSender().createSession({ sendMessage, onMessage: handler => { receive = handler; } },
      { sessionId: 'a1b2c3', chunkSats: 10, intervalSecs: 10, canPay: () => false });
    loop.start();
    expect(sendMessage).toHaveBeenCalledWith({ type: 'token_payment', chunkId: 4, encodedToken: 'private-payment' });
    receive({ type: 'payment_ack', chunkId: 4 });
    loop.stop();
    expect(listStreamPayments()).toEqual([]);
    expect(readWalletJournal().outgoing[sent()]).toEqual({ chunkId: 5, totalSatsPaid: 50, pending: null });
  });

  it('isolates a failed outgoing check from a recoverable incoming claim', async () => {
    reserve();
    updateWallet(journal => {
      journal.receipts[paymentKey(getMintUrl(), 'd4e5f6', 2)] = { kind: 'pending', token: 'incoming', plan: null };
    });
    sdk.states.mockRejectedValueOnce(new Error('offline'));
    expect((await checkStreamPayments()).map(item => item.status)).toEqual(['unresolved', 'credited']);
    expect(getBalance()).toBe(9);
    expect(listStreamPayments()).toHaveLength(1);
    expect(sdk.claim).toHaveBeenCalledOnce();
  });

  it('handles malformed and foreign records without exposing secrets or contacting another mint', async () => {
    updateWallet(journal => {
      for (const key of ['private-key', paymentKey('https://other.example', 'a1b2c3', 0)]) {
        journal.receipts[key] = { token: 'private-token', kind: 'pending', plan: null };
      }
    });
    const rows = await checkStreamPayments();
    expect(rows.map(row => row.status)).toEqual(['unresolved', 'otherMint']);
    expect(JSON.stringify(rows)).not.toContain('private');
    expect(sdk.states).not.toHaveBeenCalled();
    expect(sdk.claim).not.toHaveBeenCalled();
  });

  it('recovers saved outputs once despite simultaneous checks, a failed write and later spending', async () => {
    sdk.claim.mockRejectedValueOnce(new Error('lost response'));
    await setup().receiver.receive(0, 'private-token');
    const pending = Object.values(readWalletJournal().receipts)[0];
    if (pending?.kind !== 'pending' || !pending.plan) throw new Error('Missing recovery plan');
    sdk.restore.mockResolvedValue({ outputs: pending.plan.outputs.map(o => o.message), signatures: [{ amount: 9, id: 'key' }] });
    sdk.states.mockResolvedValue([{ state: 'SPENT' }, { state: 'UNSPENT' }]);
    vi.spyOn(localStorage, 'setItem').mockImplementationOnce(() => { throw new Error('private-error'); });
    const failed = await checkStreamPayments();
    expect(failed[0]?.status).toBe('unresolved');
    expect(JSON.stringify(failed)).not.toContain('private');
    expect(getBalance()).toBe(0);
    const [result] = await Promise.all([checkStreamPayments(), checkStreamPayments()]);
    expect(result[0]).toMatchObject({ direction: 'Incoming', amount: 9, status: 'credited' });
    expect(getBalance()).toBe(9);
    setProofs([]);
    expect(await checkStreamPayments()).toEqual([]);
    await setup().receiver.receive(0, 'private-token');
    expect(getBalance()).toBe(0);
    expect(sdk.claim).toHaveBeenCalledOnce();
    expect(sdk.restore).toHaveBeenCalledTimes(2);
  });
});

describe('session sender', () => {
  it('resumes the pending token after recreation even with zero balance and no video', async () => {
    vi.useFakeTimers();
    const sender = createCashuSender();
    setProofs([proof(11)]);
    sdk.claim.mockResolvedValue({ signatures: [8, 2].map(amount => ({ amount, id: 'key' })) });
    await sender.prepare(10, 1);
    const first = sender.createSession({ sendMessage: vi.fn(), onMessage: () => {} }, { sessionId: 'session', intervalSecs: 1, chunkSats: 10 });
    first.start();
    await vi.advanceTimersByTimeAsync(1000);
    expect(getBalance()).toBe(0);
    first.stop();
    const sent = vi.fn();
    let incoming: (message: DataChannelMessage) => void = () => {};
    const second = createCashuSender().createSession({ sendMessage: sent, onMessage: handler => { incoming = handler; } }, {
      sessionId: 'session', intervalSecs: 1, chunkSats: 10, canPay: () => false,
    });
    second.start();
    expect(sent).toHaveBeenCalledExactlyOnceWith({ type: 'token_payment', chunkId: 0, encodedToken: 'encoded' });
    incoming({ type: 'payment_ack', chunkId: 0 });
    expect(Object.values(readWalletJournal().outgoing)[0]).toEqual({ chunkId: 1, totalSatsPaid: 10, pending: null });
    expect(getBalance()).toBe(0);
    expect(sdk.claim).toHaveBeenCalledTimes(1);
    second.stop();
  });
  it('validates mint before preparing and reserves inputs after an ambiguous swap', async () => {
    const sender = createCashuSender();
    expect(() => validateCashuSessionMint('https://other.example')).toThrow('Mint mismatch');
    expect(sdk.claim).not.toHaveBeenCalled();
    validateCashuSessionMint(getMintUrl());
    setProofs([proof(21)]);
    sdk.claim.mockRejectedValue(new Error('offline'));
    await expect(sender.prepare(10, 1)).rejects.toThrow('Wallet preparation pending');
    expect(getBalance()).toBe(0);
    expect(sender.getBalance()).toBe(21); // Reserved for the swap, not spent.
  });

  it('readies about 30 minutes of payments and asks for more at half', async () => {
    setProofs(Array.from({ length: 1000 }, (_, i) => proof(8, `p${i}`)));
    const sender = createCashuSender();
    expect(await sender.prepare(8, 10)).toBe(180);
    expect(sender.preparedPayments(8)).toBe(180);
    expect(sender.needsRefill(8, 10)).toBe(false);
    setProofs(getProofs().slice(1));
    expect(await sender.prepare(8, 10)).toBe(179); // No new swap, no new fee.
    setProofs(getProofs().slice(90));
    expect(sender.preparedPayments(8)).toBe(89);
    expect(sender.needsRefill(8, 10)).toBe(true);
    expect(await sender.prepare(8, 10)).toBe(180);
    expect(await sender.prepare(8, 600)).toBe(180); // Already more than enough for a slower rate.
    expect(sdk.claim).not.toHaveBeenCalled();
  });

  it('prepares exact chunks and reports nominal paid amounts after ACK', async () => {
    vi.useFakeTimers();
    const sender = createCashuSender();
    setProofs([proof(21)]);
    sdk.claim.mockResolvedValue({ signatures: [8, 2, 8, 2].map(amount => ({ amount, id: 'key' })) });
    expect(await sender.prepare(10, 1)).toBe(2);
    expect(sdk.claim).toHaveBeenCalledOnce();
    let incoming: (message: DataChannelMessage) => void = () => {};
    const sent = vi.fn();
    const paid = vi.fn();
    const state = vi.fn();
    const loop = sender.createSession({ sendMessage: sent, onMessage: handler => { incoming = handler; } }, {
      sessionId: 'session', intervalSecs: 1, chunkSats: 10, initialChunkId: 3, initialTotalSatsPaid: 30, onStateChange: state,
    });
    loop.onChunkPaid(paid);
    loop.start();
    await vi.advanceTimersByTimeAsync(1000);
    expect(sent).toHaveBeenCalledWith({ type: 'token_payment', chunkId: 3, encodedToken: 'encoded' });
    expect(sender.getBalance()).toBe(10);
    incoming({ type: 'payment_ack', chunkId: 3 });
    expect(paid).toHaveBeenCalledWith(3, 40, 10);
    expect(state).toHaveBeenCalledWith({ chunkId: 4, totalSatsPaid: 40 });
    loop.stop();
    await vi.advanceTimersByTimeAsync(10000);
    expect(sent).toHaveBeenCalledTimes(1);
  });
});

describe('session receiver', () => {
  it('restores a lost mint response from persisted outputs after receiver recreation', async () => {
    const first = setup();
    sdk.claim.mockRejectedValueOnce(new Error('response lost after mint committed'));
    await first.receiver.receive(0, 'token');
    const pending = Object.values(readWalletJournal().receipts)[0];
    if (pending?.kind !== 'pending' || !pending.plan) throw new Error('Missing durable claim plan');
    sdk.restore.mockResolvedValue({
      outputs: pending.plan.outputs.map(output => output.message),
      signatures: [{ amount: 9, id: 'key', C_: 'signature' }],
    });
    sdk.states.mockResolvedValue([{ state: 'SPENT' }, { state: 'UNSPENT' }]);
    const resumed = setup();
    await resumed.receiver.receive(0, 'token');
    expect(resumed.sent).toEqual([{ type: 'payment_ack', chunkId: 0 }]);
    expect(getBalance()).toBe(9);
    expect(resumed.received()).toBe(9);
    expect(sdk.claim).toHaveBeenCalledTimes(1);
    setProofs([]);
    const reloaded = setup();
    await reloaded.receiver.receive(0, 'token');
    expect(getBalance()).toBe(0);
    expect(reloaded.received()).toBe(0);
    expect(reloaded.sent).toEqual([{ type: 'payment_ack', chunkId: 0 }]);
    expect(sdk.restore).toHaveBeenCalledTimes(1);
  });

  it('does not acknowledge an old signature while the incoming token remains unspent', async () => {
    sdk.claim.mockRejectedValueOnce(new Error('lost reply'));
    await setup().receiver.receive(0, 'token');
    const pending = Object.values(readWalletJournal().receipts)[0];
    if (pending?.kind !== 'pending' || !pending.plan) throw new Error('Missing recovery plan');
    sdk.restore.mockResolvedValue({ outputs: pending.plan.outputs.map(o => o.message), signatures: [{ amount: 9, id: 'key' }] });
    sdk.states.mockResolvedValue([{ state: 'UNSPENT' }, { state: 'UNSPENT' }]);
    const resumed = setup();
    await resumed.receiver.receive(0, 'token');
    expect(resumed.sent.at(-1)?.type).toBe('payment_pending');
    expect(getBalance()).toBe(0);
    expect(sdk.claim).toHaveBeenCalledOnce();
  });

  it('claims an unspent token with new outputs after the mint rejects reused ones', async () => {
    sdk.claim.mockRejectedValueOnce(Object.assign(new Error(), { code: 11003 }));
    const s = setup();
    await s.receiver.receive(0, 'token');
    expect(getBalance()).toBe(0);
    await s.receiver.receive(0, 'token');
    expect(getBalance()).toBe(9);
    expect(s.sent.at(-1)?.type).toBe('payment_ack');
    expect(sdk.claim).toHaveBeenCalledTimes(2);
  });

  it('times out a hung swap without abandoning its saved recovery outputs', async () => {
    vi.useFakeTimers();
    const s = setup();
    sdk.claim.mockReturnValue(new Promise(() => {}));
    const attempt = s.receiver.receive(0, 'token');
    await vi.advanceTimersByTimeAsync(10_000);
    await attempt;
    expect(s.sent[0]?.type).toBe('payment_pending');
    const pending = Object.values(readWalletJournal().receipts)[0];
    if (pending?.kind !== 'pending' || !pending.plan) throw new Error('Missing recovery plan');
    sdk.restore.mockResolvedValue({ outputs: pending.plan.outputs.map(output => output.message), signatures: [{ amount: 9, id: 'key', C_: 'signature' }] });
    sdk.states.mockResolvedValue([{ state: 'SPENT' }, { state: 'UNSPENT' }]);
    await s.receiver.receive(0, 'token');
    expect(getBalance()).toBe(9);
    expect(s.sent.at(-1)?.type).toBe('payment_ack');
    expect(sdk.claim).toHaveBeenCalledTimes(1);
  });

  it('refuses a swap when its recovery plan cannot be persisted', async () => {
    const s = setup();
    const original = localStorage.setItem.bind(localStorage);
    vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
      if (value.includes('blinded-')) throw new Error('Quota exceeded');
      original(key, value);
    });
    await s.receiver.receive(0, 'token');
    expect(sdk.claim).not.toHaveBeenCalled();
    expect(getBalance()).toBe(0);
    expect(s.sent[0]?.type).toBe('payment_pending');
  });

  it('recovers after the mint succeeds but local credit cannot be saved', async () => {
    const s = setup();
    const original = localStorage.setItem.bind(localStorage);
    const write = vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
      if (value.includes('"kind":"credited"')) throw new Error('Quota exceeded');
      original(key, value);
    });
    await s.receiver.receive(0, 'token');
    expect(getBalance()).toBe(0);
    expect(s.sent[0]?.type).toBe('payment_pending');
    const pending = Object.values(readWalletJournal().receipts)[0];
    if (pending?.kind !== 'pending' || !pending.plan) throw new Error('Missing recovery plan');
    write.mockRestore();
    sdk.states.mockResolvedValue([{ state: 'SPENT' }, { state: 'UNSPENT' }]);
    sdk.restore.mockResolvedValue({ outputs: pending.plan.outputs.map(output => output.message), signatures: [{ amount: 9, id: 'key', C_: 'signature' }] });
    const resumed = setup();
    await resumed.receiver.receive(0, 'token');
    expect(getBalance()).toBe(9);
    expect(sdk.claim).toHaveBeenCalledTimes(1);
    expect(resumed.sent[0]?.type).toBe('payment_ack');
  });

  it('does not submit a payment which cannot cover the receiving fee', async () => {
    const s = setup();
    sdk.decode.mockReturnValue({ mint: getMintUrl(), proofs: [proof(1)] });
    await s.receiver.receive(0, 'token');
    expect(sdk.claim).not.toHaveBeenCalled();
    expect(getBalance()).toBe(0);
    expect(s.sent[0]?.type).toBe('payment_pending');
  });

  it('never claims mixed spent and unspent inputs', async () => {
    const s = setup();
    sdk.decode.mockReturnValue({ mint: getMintUrl(), proofs: [proof(8), proof(2)] });
    sdk.states.mockResolvedValue([{ state: 'UNSPENT' }, { state: 'SPENT' }]);
    await s.receiver.receive(0, 'token');
    expect(sdk.claim).not.toHaveBeenCalled();
    expect(s.sent[0]?.type).toBe('payment_pending');
  });
  it('persists net sats before acknowledging the payment', async () => {
    const s = setup();
    sdk.states.mockImplementation(async () => { s.events.push('check'); return [{ state: 'UNSPENT' }]; });
    sdk.claim.mockImplementation(async () => {
      s.events.push('swap:9');
      return { signatures: [{ amount: 9, id: 'key', C_: 'signature' }] };
    });
    const unsubscribe = onBalanceChange(balance => s.events.push(`wallet:${balance}`));
    await s.receiver.receive(0, 'token');
    unsubscribe();
    expect(s.events).toEqual(['check', 'swap:9', 'wallet:9', 'received:9', 'payment_ack', 'ready']);
    expect(s.received()).toBe(9);
    expect(getBalance()).toBe(9);
  });

  it.each([
    ['decode', 'invalid_token'],
    ['spent', 'Mint settlement pending. Retrying the same payment.'],
    ['check', 'Mint settlement pending. Retrying the same payment.'],
    ['claim', 'Mint settlement pending. Retrying the same payment.'],
  ])('rejects %s without credit or counter changes', async (failure, reason) => {
    const s = setup();
    if (failure === 'decode') sdk.decode.mockImplementation(() => { throw new Error('broken'); });
    if (failure === 'spent') sdk.states.mockResolvedValue([{ state: 'SPENT' }]);
    if (failure === 'check') sdk.states.mockRejectedValue(new Error('broken'));
    if (failure === 'claim') sdk.claim.mockRejectedValue(new Error('broken'));
    await s.receiver.receive(0, 'token');
    expect(s.sent).toEqual([{ type: failure === 'decode' ? 'payment_nack' : 'payment_pending', chunkId: 0, reason }]);
    expect(s.received()).toBe(0);
    expect(getBalance()).toBe(0);
    if (failure !== 'claim') expect(sdk.claim).not.toHaveBeenCalled();
  });

  it('waits for pending proofs and retries only after they become unspent', async () => {
    const s = setup();
    sdk.states.mockResolvedValueOnce([{ state: 'PENDING' }]);
    await s.receiver.receive(0, 'token');
    expect(sdk.claim).not.toHaveBeenCalled();
    sdk.states.mockResolvedValue([{ state: 'UNSPENT' }]);
    await s.receiver.receive(0, 'token');
    expect(s.sent).toEqual([
      { type: 'payment_pending', chunkId: 0, reason: 'Mint settlement pending. Retrying the same payment.' },
      { type: 'payment_ack', chunkId: 0 },
    ]);
    expect(s.received()).toBe(9);
  });

  it('shares an in-flight claim and replies on the current channel', async () => {
    const replies: string[] = [];
    let channel = 'old';
    const receiver = createCashuReceiver({
      sendMessage: message => replies.push(`${channel}:${message.type}`),
      onReceived: () => {}, onReady: () => {},
    });
    receiver.reset('session');
    let release!: (value: { signatures: { amount: number; id: string; C_: string }[] }) => void;
    const claim = new Promise<{ signatures: { amount: number; id: string; C_: string }[] }>(resolve => { release = resolve; });
    sdk.claim.mockReturnValue(claim);
    const first = receiver.receive(0, 'token');
    const second = receiver.receive(0, 'token');
    channel = 'new';
    release({ signatures: [{ amount: 9, id: 'key', C_: 'signature' }] });
    await Promise.all([first, second]);
    expect(sdk.claim).toHaveBeenCalledTimes(1);
    expect(replies).toEqual(['new:payment_ack', 'new:payment_ack']);
    expect(getBalance()).toBe(9);
  });

  it('repeats a lost ACK without mint access or resurrecting spent wallet funds', async () => {
    const s = setup();
    await s.receiver.receive(2, 'token');
    setProofs([]);
    sdk.decode.mockClear();
    sdk.states.mockRejectedValue(new Error('offline'));
    await s.receiver.receive(2, 'token');
    expect(sdk.decode).not.toHaveBeenCalled();
    expect(sdk.claim).toHaveBeenCalledTimes(1);
    expect(s.sent).toEqual([0, 1].map(() => ({ type: 'payment_ack', chunkId: 2 })));
    expect(s.received()).toBe(9);
    expect(getBalance()).toBe(0);
  });

  it('rejects a different token for the same chunk without contacting the mint', async () => {
    const s = setup();
    await s.receiver.receive(0, 'token');
    await s.receiver.receive(0, 'other-token');
    expect(sdk.claim).toHaveBeenCalledTimes(1);
    expect(s.sent.at(-1)).toEqual({ type: 'payment_nack', chunkId: 0, reason: 'conflicting_chunk_token' });
  });

  it('keeps credit when sending an ACK fails and confirms a retransmission', async () => {
    const sendMessage = vi.fn().mockImplementationOnce(() => { throw new Error('closed channel'); });
    const onReceived = vi.fn();
    const receiver = createCashuReceiver({ sendMessage, onReceived, onReady: () => {} });
    receiver.reset('session');
    await receiver.receive(0, 'token');
    await receiver.receive(0, 'token');
    expect(sendMessage).toHaveBeenCalledTimes(2);
    expect(onReceived).toHaveBeenCalledExactlyOnceWith(9);
    expect(sdk.claim).toHaveBeenCalledTimes(1);
    expect(getBalance()).toBe(9);
  });
});
