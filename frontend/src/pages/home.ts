import { createApp } from 'vue';
import HomeApp from '../app/HomeApp.vue';
import { cashuHomeWallet } from '../payments/cashu-home-wallet.js';
import { getMintUrl } from '../lib/config.js';
import { walletPage } from './wallet-page.js';

const app = createApp(HomeApp, {
  wallet: cashuHomeWallet,
  navigate: (url: string) => { window.location.href = url; },
  search: window.location.search,
  mintUrl: getMintUrl(),
});
walletPage(() => app.mount(document.body), () => app.unmount());
