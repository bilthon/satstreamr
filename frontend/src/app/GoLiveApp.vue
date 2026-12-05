<script setup lang="ts">
import { computed, onUnmounted, reactive } from 'vue';
import { INTERVALS, FREE_PREVIEWS, perMinute, perHour, formatSats, type StreamTerms } from '../lib/stream-terms.js';
import { saveStreamTerms } from '../lib/session-storage.js';
import type { MediaSelection } from '../lib/media-capture.js';

const props = defineProps<{
  startSession: (stream: MediaStream, selection: MediaSelection) => void;
  mintUrl: string;
  // The composition root owns media acquisition; the view only asks for it.
  acquireMedia: (source: 'camera' | 'screen', microphone: boolean) => Promise<MediaStream>;
}>();

const s = reactive({
  rate: '5',
  interval: 5 as StreamTerms['intervalSeconds'],
  free: 0 as StreamTerms['freePreviewSeconds'],
  source: 'camera' as 'camera' | 'screen',
  mic: true,
  rateError: false,
  denied: false,
  busy: false,
});

let disposed = false;
onUnmounted(() => { disposed = true; });
const rateSats = computed(() => Number(s.rate));
const terms = computed<StreamTerms>(() => ({
  rateSats: Math.max(0, rateSats.value),
  intervalSeconds: s.interval,
  freePreviewSeconds: s.free,
}));

async function goLive(source: 'camera' | 'screen'): Promise<void> {
  if (s.busy) return;
  if (!Number.isSafeInteger(rateSats.value) || rateSats.value < 1) {
    s.rateError = true;
    return;
  }
  s.rateError = false;
  s.busy = true;
  const selection: MediaSelection = { source, microphone: s.mic };
  try {
    const stream = await props.acquireMedia(selection.source, selection.microphone);
    if (disposed) {
      stream.getTracks().forEach(track => track.stop());
      return;
    }
    try {
      saveStreamTerms({ rateSats: rateSats.value, intervalSeconds: s.interval, freePreviewSeconds: s.free });
      props.startSession(stream, selection);
    } catch (error) {
      stream.getTracks().forEach(track => track.stop());
      throw error;
    }
  } catch (error) {
    console.warn('[go-live] media request failed', error);
    s.denied = true;
    s.busy = false;
  }
}

function start(): void { void goLive(s.source); }
function retry(): void { s.denied = false; }
function shareScreen(): void { s.denied = false; s.source = 'screen'; void goLive('screen'); }
function onRateInput(): void { s.rateError = false; }
</script>

<template>
  <header class="app-bar">
    <div class="container inner">
      <a class="brand" href="/">
        <span class="brand-mark"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#0a0b14" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="6 4 20 12 6 20 6 4" /></svg></span>
        Satstreamr
      </a>
      <div class="row center gap-24 small">
        <a class="muted" href="/how-it-works">Technical details</a>
        <a class="muted" href="/app">← Back to app</a>
      </div>
    </div>
  </header>

  <main class="container stack gap-28" style="padding-block: clamp(24px, 5vw, 40px) 80px">
    <div class="stack gap-8">
      <h1 style="font-size: 36px; letter-spacing: -0.02em">Go live</h1>
      <p class="muted">Pick what to share and set your price. You don't need a balance to stream.</p>
    </div>

    <div class="row gap-28" style="align-items: flex-start">
      <!-- Preview -->
      <section class="card stack gap-14" style="flex: 999 1 560px; padding: 16px">
        <div class="preview" id="preview" :hidden="s.denied">
          <svg width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="#3b4566" stroke-width="1.5" aria-hidden="true"><path d="M23 7l-7 5 7 5V7z" /><rect x="1" y="5" width="15" height="14" rx="2" /></svg>
          <span id="preview-label">{{ s.source === 'camera' ? 'Camera preview' : 'Screen preview' }}</span>
        </div>
        <div class="preview" id="cam-denied" :hidden="!s.denied" style="border: 1px solid rgba(247,147,26,.45)">
          <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="#f5b66b" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="10" /><path d="M12 7v6M12 16.5v.5" /></svg>
          <strong class="text-amber" style="font-size: 18px">Camera access is blocked</strong>
          <span style="max-width: 420px; line-height: 1.5">Your browser didn't let Satstreamr use the camera. Click the camera icon in the address bar, allow access, then try again. You can also share your screen instead.</span>
          <div class="row gap-10" style="justify-content: center">
            <button type="button" class="btn btn-primary btn-sm" id="cam-retry" @click="retry">Try again</button>
            <button type="button" class="btn btn-ghost btn-sm" id="cam-screen" @click="shareScreen">Share screen instead</button>
          </div>
        </div>
        <div class="row gap-10" role="group" aria-label="What to share">
          <button type="button" class="toggle" id="source-camera" :aria-pressed="s.source === 'camera'" @click="s.source = 'camera'">Camera</button>
          <button type="button" class="toggle" id="source-screen" :aria-pressed="s.source === 'screen'" @click="s.source = 'screen'">Screen</button>
          <button type="button" class="toggle ml-auto" id="mic" :aria-pressed="s.mic" style="border-color: var(--line-strong)" @click="s.mic = !s.mic">{{ s.mic ? 'Mic on' : 'Mic off' }}</button>
        </div>
      </section>

      <!-- Price -->
      <aside class="card orange stack gap-20" style="flex: 1 1 360px">
        <h2 style="font-size: 22px">Set your price</h2>
        <div class="field">
          <label for="rate">Viewer pays</label>
          <div class="row center gap-10" style="flex-wrap: nowrap">
            <input class="input" id="rate" type="text" inputmode="numeric" v-model="s.rate" style="width: 110px; font-size: 18px" @input="onRateInput" />
            <span class="sat" style="font-size: 20px">S</span>
          </div>
        </div>
        <div class="field">
          <span class="small muted" id="every-lbl">Every</span>
          <div class="row gap-8" role="group" aria-labelledby="every-lbl">
            <button v-for="iv in INTERVALS" :key="iv" type="button" class="pill-choice" :data-interval="iv" :aria-pressed="s.interval === iv" @click="s.interval = iv">{{ iv }} s</button>
          </div>
        </div>
        <div class="field">
          <span class="small muted" id="free-lbl">Free preview</span>
          <div class="row gap-8" role="group" aria-labelledby="free-lbl">
            <button v-for="fp in FREE_PREVIEWS" :key="fp" type="button" class="pill-choice" :data-free="fp" :aria-pressed="s.free === fp" @click="s.free = fp">{{ fp === 0 ? 'Off' : `${fp} s` }}</button>
          </div>
          <span class="tiny muted" style="line-height: 1.5">The viewer watches for free this long before the first payment, so they can check the stream works.</span>
        </div>
        <div class="well kv compact">
          <div><span>Per minute</span><span class="text-orange" style="font-weight: 700" id="per-min">{{ formatSats(perMinute(terms)) }} <span class="sat">S</span></span></div>
          <div><span>Per hour</span><span id="per-hour">{{ formatSats(perHour(terms)) }} <span class="sat">S</span></span></div>
          <div><span>Free preview</span><span id="free-text">{{ s.free ? `First ${s.free} s` : 'None' }}</span></div>
          <div><span>Mint</span><span id="go-mint">{{ mintUrl }}</span></div>
        </div>
        <p class="error-text" id="rate-err" role="alert" :hidden="!s.rateError">Set a price of at least 1 sat.</p>
        <button class="btn btn-primary btn-lg btn-block" id="start" type="button" :disabled="s.busy" @click="start">Start stream and get link</button>
        <p class="tiny muted">The viewer sees these terms before joining. You can't change them mid-session.</p>
      </aside>
    </div>
  </main>
</template>
