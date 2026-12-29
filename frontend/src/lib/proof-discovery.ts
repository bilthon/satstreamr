import { CashuMint, CashuWallet, OutputData, type MintKeys, type Proof } from '@cashu/cashu-ts';
import { mnemonicToSeedWebcrypto, validateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { getMintUrl } from './config.js';
import { mintRequest } from './mint-outputs.js';
import { supportedKeyset } from './payment-journal.js';

interface Finding {
  counter: number;
  proof: Proof;
  state: 'UNSPENT' | 'PENDING' | 'SPENT';
}

// A range describes search coverage only. Neither its end nor the last signature
// tells us which counters were reserved without ever receiving a signature.
type Search = { gapLimit: number } | { start: number; count: number };
const counterLimit = 2 ** 31;

// Public mints limit requests per minute, and a full search needs dozens.
async function withinRateLimit<T>(request: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try { return await mintRequest(request()); }
    catch (error) {
      if (attempt === 10 || !(error instanceof Error) || !('status' in error) || error.status !== 429) throw error;
      await new Promise(resolve => setTimeout(resolve, 10_000));
    }
  }
}

async function scanBatch(wallet: CashuWallet, seed: Uint8Array, keys: MintKeys, start: number, count: number) {
  const batch = OutputData.createDeterministicData(0, seed, start, keys, Array(count).fill(0));
  const requested = new Map(batch.map((output, i) => [output.blindedMessage.B_, { output, counter: start + i }]));
  const { outputs, signatures } = await withinRateLimit(() => wallet.mint.restore({ outputs: batch.map(o => o.blindedMessage) }));
  if (outputs.length !== signatures.length) throw new Error();
  if (!outputs.length) return [];
  const matches = outputs.map((message, i) => {
    const match = requested.get(message.B_);
    const signature = signatures[i];
    if (!match || !signature || message.id !== keys.id || signature.id !== keys.id
      || !Number.isSafeInteger(signature.amount) || signature.amount <= 0 || !keys.keys[signature.amount]
      || (message.amount !== 0 && message.amount !== signature.amount)) throw new Error();
    requested.delete(message.B_);
    match.output.blindedMessage.amount = signature.amount;
    return { counter: match.counter, proof: match.output.toProof(signature, keys) };
  });
  const states = await withinRateLimit(() => wallet.checkProofsStates(matches.map(m => m.proof)));
  if (states.length !== matches.length) throw new Error();
  return matches.map((match, i): Finding => {
    const state = states[i]?.state;
    if (state !== 'UNSPENT' && state !== 'PENDING' && state !== 'SPENT') throw new Error();
    return { ...match, state };
  });
}

export async function discoverProofs(words: string, search: Search = { gapLimit: 2000 }) {
  const mint = getMintUrl();
  const progressive = 'gapLimit' in search;
  const start = progressive ? 0 : search.start;
  const count = progressive ? search.gapLimit : search.count;
  if (!Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(count) || count < 1
    || (!progressive && count > 1200) || start + count > counterLimit) throw new Error('Invalid discovery range');
  const phrase = words.trim().split(/\s+/).join(' ');
  if (phrase.split(' ').length !== 12 || !validateMnemonic(phrase, wordlist)) throw new Error('Invalid recovery phrase. Check the spelling and order of the 12 words.');
  const seed = await mnemonicToSeedWebcrypto(phrase);
  try {
    const client = new CashuMint(mint);
    const wallet = new CashuWallet(client, { unit: 'sat' });
    const { keysets } = await withinRateLimit(() => client.getKeySets());
    const ids = keysets.filter(k => k.unit === 'sat').map(k => k.id);
    if (!ids.length || new Set(ids).size !== ids.length || !ids.every(supportedKeyset)) throw new Error();
    const findings: Finding[] = [];
    const endExclusive: Record<string, number> = {};
    for (const id of ids) {
      const response = await withinRateLimit(() => client.getKeys(id));
      const keys = response.keysets.find(k => k.id === id && k.unit === 'sat');
      if (!keys) throw new Error();
      let end = start + count;
      let cursor = start;
      while (cursor < end) {
        const size = Math.min(100, end - cursor);
        const batch = await scanBatch(wallet, seed, keys, cursor, size);
        findings.push(...batch);
        cursor += size;
        if (progressive) {
          // Even a spent signature proves activity. Responses may be out of order.
          for (const { counter } of batch) end = Math.min(counterLimit, Math.max(end, counter + 1 + count));
        }
      }
      endExclusive[id] = cursor;
    }
    return { mint, keysets: ids, start, endExclusive, findings };
  } catch {
    throw new Error('Search interrupted. Nothing was changed. Check your connection and try again.');
  } finally { seed.fill(0); }
}
