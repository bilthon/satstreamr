import { createApp, type App } from 'vue';
import RoomApp from '../app/RoomApp.vue';
import { createRoomServices } from '../app/room-services.js';
import { walletPage } from './wallet-page.js';

let app: App | undefined;
walletPage(() => {
  app = createApp(RoomApp, { services: createRoomServices(), search: window.location.search });
  app.mount(document.body);
}, () => app?.unmount());
