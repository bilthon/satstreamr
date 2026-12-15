import { createApp } from 'vue';
import LandingApp from '../app/LandingApp.vue';

// An invite link shared as `/?join=<code>` belongs on the app. Forward it to
// /app, carrying the same query and hash, before anything mounts.
const params = new URLSearchParams(window.location.search);
if (params.has('join')) {
  window.location.replace('/app' + window.location.search + window.location.hash);
} else {
  createApp(LandingApp).mount(document.body);
}
