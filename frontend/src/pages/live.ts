import { createApp, type App } from 'vue';
import GoLiveApp from '../app/GoLiveApp.vue';
import { getMintUrl } from '../lib/config.js';
import RoomApp from '../app/RoomApp.vue';
import { createRoomServices } from '../app/room-services.js';

// Composition root: media acquisition lives here, not inside the Vue view.
async function acquireMedia(source: 'camera' | 'screen', microphone: boolean): Promise<MediaStream> {
  if (source === 'camera') return navigator.mediaDevices.getUserMedia({ video: true, audio: microphone });
  const stream = await navigator.mediaDevices.getDisplayMedia({ video: true });
  try {
    if (microphone) {
      const audio = await navigator.mediaDevices.getUserMedia({ audio: true });
      audio.getAudioTracks().forEach(track => stream.addTrack(track));
    }
    return stream;
  } catch (error) {
    stream.getTracks().forEach(track => track.stop());
    throw error;
  }
}

let app: App | undefined;
function mount(): void {
  if (window.location.pathname === '/app/session') {
    app = createApp(RoomApp, { services: createRoomServices(), search: window.location.search });
    app.mount(document.body);
    return;
  }
  app = createApp(GoLiveApp, {
    startSession: (stream: MediaStream) => {
      unmount();
      window.history.replaceState(null, '', '/app/session');
      document.title = 'Session · Satstreamr';
      app = createApp(RoomApp, { services: createRoomServices(stream), search: '' });
      app.mount(document.body);
    },
    mintUrl: getMintUrl(),
    acquireMedia,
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
