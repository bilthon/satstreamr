/**
 * The Cashu mint this installation uses. The operator chooses it with VITE_MINT_URL when building,
 * and vite.config.ts refuses to build without it. Users write it down with their recovery phrase.
 * The development server falls back to the Vite proxy at /mint.
 */
export function getMintUrl(): string {
  const env = import.meta.env['VITE_MINT_URL'] as string | undefined;
  return env ? env.trim().replace(/\/+$/, '') : `${window.location.origin}/mint`;
}

/** Before 0.5, satstreamr.com reached its mint through this proxy and saved the proxy URL in wallets. */
const LEGACY_PROXY_URL = 'https://satstreamr.com/mint';
const LEGACY_MINT_URL = 'https://mint.cubabitcoin.org';

/** Points old records at the mint itself. Other installations are unaffected. */
export function replaceLegacyMint(text: string): string {
  return getMintUrl() === LEGACY_MINT_URL ? text.replaceAll(LEGACY_PROXY_URL, LEGACY_MINT_URL) : text;
}
