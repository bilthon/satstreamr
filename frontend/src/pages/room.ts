import { createApp, type App } from 'vue';
import RoomApp from '../app/RoomApp.vue';
import { createRoomServices } from '../app/room-services.js';

let app: App | undefined;
function mount(): void {
  app = createApp(RoomApp, { services: createRoomServices(), search: window.location.search });
  app.mount(document.body);
}
function unmount(): void {
  app?.unmount();
  app = undefined;
}
function restore(event: PageTransitionEvent): void {
  if (event.persisted && !app) mount();
}
mount();
window.addEventListener('pagehide', unmount);
window.addEventListener('pageshow', restore);
if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    window.removeEventListener('pagehide', unmount);
    window.removeEventListener('pageshow', restore);
    unmount();
  });
}
