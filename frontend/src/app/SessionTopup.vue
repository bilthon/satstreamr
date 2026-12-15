<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, useTemplateRef } from 'vue';
import QRCode from 'qrcode';
import type { HomeWallet } from '../payments/home-wallet.js';
import { formatSats } from '../lib/stream-terms.js';

const props = defineProps<{ rate: number; interval: number; deposit: HomeWallet['deposit'] }>();
const emit = defineEmits<{ close: [] }>();
type TopupState = { kind: 'form' } | { kind: 'loading'; amount: number }
  | { kind: 'invoice'; amount: number; invoice: string }
  | { kind: 'paid'; amount: number } | { kind: 'error'; message: string };
const state = ref<TopupState>({ kind: 'form' });
const choice = ref<10 | 30 | 60 | 'custom'>(10);
const custom = ref('');
const copied = ref(false);
const qr = useTemplateRef<HTMLCanvasElement>('qr');
const amount = computed(() => choice.value === 'custom' ? Number(custom.value) : Math.ceil(props.rate * 60 / props.interval * choice.value));
let controller: AbortController | undefined;
onUnmounted(() => controller?.abort());

async function generate(): Promise<void> {
  if (state.value.kind === 'loading' || state.value.kind === 'invoice') return;
  const sats = amount.value;
  if (!Number.isSafeInteger(sats) || sats < props.rate) {
    state.value = { kind: 'error', message: `Enter at least ${props.rate} sats, enough for one payment.` };
    return;
  }
  controller?.abort();
  const request = new AbortController();
  controller = request;
  state.value = { kind: 'loading', amount: sats };
  try {
    const result = await props.deposit(sats, invoice => {
      if (request.signal.aborted) return;
      state.value = { kind: 'invoice', amount: sats, invoice };
      void nextTick().then(() => {
        if (!request.signal.aborted && qr.value) return QRCode.toCanvas(qr.value, `lightning:${invoice}`, { width: 180 });
      }).catch(() => { /* The invoice remains available to copy if QR rendering fails. */ });
    }, request.signal);
    if (request.signal.aborted) return;
    state.value = result === 'paid' ? { kind: 'paid', amount: sats }
      : { kind: 'error', message: result === 'expired' ? 'Invoice expired. Try again.' : 'Deposit cancelled.' };
  } catch (error) {
    if (!request.signal.aborted) state.value = { kind: 'error', message: error instanceof Error ? error.message : String(error) };
  }
}

async function copyInvoice(): Promise<void> {
  if (state.value.kind !== 'invoice') return;
  try {
    await navigator.clipboard.writeText(state.value.invoice);
    copied.value = true;
  } catch { copied.value = false; }
}
</script>

<template>
  <section id="session-topup" class="card cashu stack gap-16" aria-labelledby="session-topup-title">
    <div class="row between center gap-10">
      <h2 id="session-topup-title" style="font-size: 20px">Top up without leaving</h2>
      <button class="btn btn-ghost btn-sm" type="button" aria-label="Close top up" @click="emit('close')">Close</button>
    </div>
    <p class="small muted">The video keeps playing. Unused sats stay in your wallet.</p>
    <template v-if="state.kind === 'form' || state.kind === 'error'">
      <div class="stack gap-8" role="group" aria-label="Watch time to add">
        <button v-for="minutes in ([10, 30, 60] as const)" :key="minutes" class="option" type="button" :aria-pressed="choice === minutes" @click="choice = minutes">
          <span>{{ minutes === 60 ? '1 hour' : `${minutes} min` }}</span><span class="mono">{{ formatSats(Math.ceil(rate * 60 / interval * minutes)) }} <span class="sat">S</span></span>
        </button>
        <button class="option" type="button" :aria-pressed="choice === 'custom'" @click="choice = 'custom'">Custom amount</button>
      </div>
      <label v-if="choice === 'custom'" class="field">Amount in sats<input class="input" inputmode="numeric" v-model="custom" /></label>
      <p v-if="state.kind === 'error'" class="text-amber small" role="alert">{{ state.message }}</p>
      <button class="btn btn-primary" type="button" @click="generate">Get invoice</button>
    </template>
    <p v-else-if="state.kind === 'loading'" role="status">Creating invoice…</p>
    <template v-else-if="state.kind === 'invoice'">
      <p>Pay {{ formatSats(state.amount) }} <span class="sat">S</span> with Lightning</p>
      <div class="qr" style="align-self: center"><canvas ref="qr" aria-label="Lightning invoice QR code"></canvas></div>
      <code class="code-line">{{ state.invoice }}</code>
      <button class="btn btn-outline" type="button" @click="copyInvoice">{{ copied ? 'Copied' : 'Copy invoice' }}</button>
      <p class="small muted" role="status">Waiting for payment…</p>
    </template>
    <p v-else class="text-teal" role="status">Received {{ formatSats(state.amount) }} <span class="sat">S</span>. Your balance is updated.</p>
  </section>
</template>
