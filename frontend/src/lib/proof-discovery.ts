import { CashuMint, CashuWallet, OutputData, type MintKeys, type Proof } from '@cashu/cashu-ts';
import { mnemonicToSeedWebcrypto, validateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { getMintUrl } from './config.js';
import { mintRequest } from './mint-outputs.js';
import { supportedKeyset } from './payment-journal.js';
import { seedFingerprint } from './output-plan.js';

interface Finding {
  blinded: string;
  counter: number;
  proof: Proof;
  state: 'UNSPENT' | 'PENDING' | 'SPENT';
}

// A range describes search coverage only. Neither its end nor the last signature
// tells us which counters were reserved without ever receiving a signature.
export interface SearchWindow { start: number; count: number }

async function scanBatch(wallet: CashuWallet, seed: Uint8Array, keys: MintKeys, start: number, count: number) {
  const batch = OutputData.createDeterministicData(0, seed, start, keys, Array(count).fill(0));
  const requested = new Map(batch.map((output, i) => [output.blindedMessage.B_, { output, counter: start + i }]));
  const { outputs, signatures } = await mintRequest(wallet.mint.restore({ outputs: batch.map(o => o.blindedMessage) }));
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
    return { blinded: message.B_, counter: match.counter, proof: match.output.toProof(signature, keys) };
  });
  const states = await mintRequest(wallet.checkProofsStates(matches.map(m => m.proof)));
  if (states.length !== matches.length) throw new Error();
  return matches.map((match, i): Finding => {
    const state = states[i]?.state;
    if (state !== 'UNSPENT' && state !== 'PENDING' && state !== 'SPENT') throw new Error();
    return { ...match, state };
  });
}

export async function discoverProofs(words: string, window: SearchWindow = { start: 0, count: 1200 }) {
  const mint = getMintUrl();
  if (!import.meta.env.DEV || mint !== 'http://127.0.0.1:13338') throw new Error('Verification only');
  const { start, count } = window;
  if (!Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(count) || count < 1
    || count > 1200 || start + count > 2 ** 31) throw new Error('Invalid discovery range');
  const phrase = words.trim().split(/\s+/).join(' ');
  if (phrase.split(' ').length !== 12 || !validateMnemonic(phrase, wordlist)) throw new Error('Invalid recovery phrase');
  const seed = await mnemonicToSeedWebcrypto(phrase);
  try {
    const client = new CashuMint(mint);
    const wallet = new CashuWallet(client, { unit: 'sat' });
    const { keysets } = await mintRequest(client.getKeySets());
    const ids = keysets.filter(k => k.unit === 'sat').map(k => k.id);
    if (!ids.length || new Set(ids).size !== ids.length || !ids.every(supportedKeyset)) throw new Error();
    const findings: Finding[] = [];
    for (const id of ids) {
      const response = await mintRequest(client.getKeys(id));
      const keys = response.keysets.find(k => k.id === id && k.unit === 'sat');
      if (!keys) throw new Error();
      for (let i = start; i < start + count; i += 100) {
        findings.push(...await scanBatch(wallet, seed, keys, i, Math.min(100, start + count - i)));
      }
    }
    return { mint, seedId: await seedFingerprint(seed), keysets: ids, start, endExclusive: start + count, findings };
  } catch {
    throw new Error('Discovery incomplete. Check the mint and retry.');
  } finally { seed.fill(0); }
}
