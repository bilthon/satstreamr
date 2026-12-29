/** The mint every production wallet uses. Users write it down together with their recovery phrase. */
export const MINT_URL = 'https://mint.cubabitcoin.org';

/** Earlier releases reached the same mint through this nginx proxy and saved the proxy URL in wallets. */
export const LEGACY_MINT_URL = 'https://satstreamr.com/mint';

/**
 * Production builds always return MINT_URL. Development servers use VITE_MINT_URL (the regtest
 * verification stack) or the Vite proxy at /mint, so local work never touches real funds.
 */
export function getMintUrl(): string {
  if (!import.meta.env.DEV) return MINT_URL;
  const env = import.meta.env['VITE_MINT_URL'] as string | undefined;
  return env || `${window.location.origin}/mint`;
}
