import { createApp, defineAsyncComponent } from 'vue';
import HomeApp from '../app/HomeApp.vue';
import { cashuHomeWallet } from '../payments/cashu-home-wallet.js';
import { getMintUrl } from '../lib/config.js';
import { walletPage } from './wallet-page.js';

const seedPreview = import.meta.env.DEV && getMintUrl() === 'http://127.0.0.1:13338'
  && new URLSearchParams(window.location.search).has('seed-preview');
const app = seedPreview ? createApp(defineAsyncComponent(() => import('../app/SeedPreview.vue'))) : createApp(HomeApp, {
  wallet: cashuHomeWallet,
  navigate: (url: string) => { window.location.href = url; },
  search: window.location.search,
  mintUrl: getMintUrl(),
});
walletPage(() => app.mount(document.body), () => app.unmount());
