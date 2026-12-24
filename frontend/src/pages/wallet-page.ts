import { createApp, type App } from 'vue';
import ReadOnlyWallet from '../app/ReadOnlyWallet.vue';
import { claimWallet } from '../lib/wallet-ownership.js';

export function walletPage(mount: () => void, unmount: () => void): void {
  let secondary: App | undefined;
  let mounted = false;
  const release = claimWallet(access => {
    if (access === 'owner') {
      mount();
      mounted = true;
    } else {
      secondary = createApp(ReadOnlyWallet, { reason: access });
      secondary.mount(document.body);
    }
  });
  function dispose(): void {
    release();
    secondary?.unmount();
    if (mounted) unmount();
  }
  function restore(event: PageTransitionEvent): void {
    if (event.persisted) window.location.reload();
  }
  window.addEventListener('pagehide', dispose, { once: true });
  window.addEventListener('pageshow', restore);
  import.meta.hot?.dispose(() => {
    window.removeEventListener('pagehide', dispose);
    window.removeEventListener('pageshow', restore);
    dispose();
  });
}
