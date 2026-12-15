import { createApp, type App } from 'vue';
import GoLiveApp from '../app/GoLiveApp.vue';
import { getMintUrl } from '../lib/config.js';
import RoomApp from '../app/RoomApp.vue';
import { createRoomServices } from '../app/room-services.js';

import { captureMedia, type MediaSelection } from '../lib/media-capture.js';

let app: App | undefined;
function mount(): void {
  if (window.location.pathname === '/app/session') {
    app = createApp(RoomApp, { services: createRoomServices(), search: window.location.search });
    app.mount(document.body);
    return;
  }
  app = createApp(GoLiveApp, {
    startSession: (stream: MediaStream, selection: MediaSelection) => {
      unmount();
      window.history.replaceState(null, '', '/app/session');
      document.title = 'Session · Satstreamr';
      app = createApp(RoomApp, { services: createRoomServices({ stream, selection }), search: '' });
      app.mount(document.body);
    },
    mintUrl: getMintUrl(),
    acquireMedia: (source: MediaSelection['source'], microphone: boolean) => captureMedia({ source, microphone }),
  });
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
