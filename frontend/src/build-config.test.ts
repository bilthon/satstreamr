import { afterEach, expect, it, vi } from 'vitest';
import { requireMintUrl } from './build-config.js';
import { getMintUrl, replaceLegacyMint } from './lib/config.js';

afterEach(() => vi.unstubAllEnvs());

it.each([undefined, '', '  '])('refuses to build without a mint (%j)', value => {
  expect(() => requireMintUrl(value)).toThrow('VITE_MINT_URL is required');
});
it.each(['mint.example.com', 'http://mint.example.com', 'https://user:pw@mint.example.com', 'https://mint.example.com/?a=1'])('rejects %s', value => {
  expect(() => requireMintUrl(value)).toThrow('VITE_MINT_URL');
});
it.each(['https://mint.example.com', 'https://example.com/mint', 'http://127.0.0.1:3338'])('accepts %s', value => {
  expect(requireMintUrl(value)).toBe(value);
});
it('ignores a trailing slash and rewrites the old proxy only for its own mint', () => {
  vi.stubEnv('VITE_MINT_URL', 'https://mint.cubabitcoin.org/');
  expect(getMintUrl()).toBe('https://mint.cubabitcoin.org');
  expect(replaceLegacyMint('["https://satstreamr.com/mint","id"]')).toBe('["https://mint.cubabitcoin.org","id"]');
  vi.stubEnv('VITE_MINT_URL', 'https://mint.example.com');
  expect(replaceLegacyMint('https://satstreamr.com/mint')).toBe('https://satstreamr.com/mint');
});
