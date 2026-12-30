/** Returns the operator's mint, or explains why the build cannot continue. */
export function requireMintUrl(value: string | undefined): string {
  if (!value?.trim()) {
    throw new Error('VITE_MINT_URL is required. Set it to the Cashu mint that will hold your users\' funds, for example VITE_MINT_URL=https://mint.example.com npm run build');
  }
  let url: URL;
  try { url = new URL(value.trim()); }
  catch { throw new Error(`VITE_MINT_URL is not a valid URL: ${value}`); }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) throw new Error(`VITE_MINT_URL must use https: ${value}`);
  if (url.search || url.hash || url.username) throw new Error(`VITE_MINT_URL must not contain credentials, a query or a fragment: ${url.origin}${url.pathname}`);
  return value.trim();
}
