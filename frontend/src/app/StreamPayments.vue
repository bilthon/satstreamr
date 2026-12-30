<script setup lang="ts">
import { computed, ref } from 'vue';
import type { HomeWallet, StreamPayment } from '../payments/home-wallet.js';
import { formatSats } from '../lib/stream-terms.js';

const props = defineProps<{ wallet: HomeWallet }>();
const payments = ref(props.wallet.listStreamPayments());
const checking = ref(false);
const failed = ref(false);
const canCheck = computed(() => payments.value.some(p => ['pending', 'unspent', 'unresolved'].includes(p.status)));
const labels: Record<StreamPayment['status'], string> = {
  pending: 'Awaiting confirmation',
  credited: 'Credited after mint fees',
  spent: 'Spent at the mint. Streamer confirmation missing. Do not pay again.',
  unspent: 'Still unspent. The streamer may hold the token, so it stays reserved.',
  unresolved: 'Not confirmed. Keep your wallet data and check again later.',
  otherMint: 'Requires the original mint. Keep your wallet data.',
};
async function check(): Promise<void> {
  if (checking.value) return;
  checking.value = true;
  failed.value = false;
  try { payments.value = await props.wallet.checkStreamPayments(); }
  catch { failed.value = true; }
  finally { checking.value = false; }
}
</script>

<template>
  <section v-if="payments.length" class="card stack gap-12" id="stream-payments">
    <h2>Streaming payments</h2>
    <p v-if="canCheck">Check with the mint and collect incoming payments without reopening the session. This never sends a new payment.</p>
    <div class="stack gap-12" role="status" :aria-busy="checking">
      <div v-for="(payment, index) in payments" :key="index">
        <div class="tiny muted">Session {{ payment.session }} · Payment #{{ payment.chunkId + 1 }}</div>
        <strong>{{ payment.direction }}<template v-if="payment.amount !== null"> · {{ formatSats(payment.amount) }} {{ payment.amount === 1 ? 'sat' : 'sats' }}</template></strong>
        <p class="small">{{ labels[payment.status] }}</p>
      </div>
      <p v-if="failed" class="error-text">Unable to check payments. Keep your wallet data and try again.</p>
    </div>
    <button v-if="canCheck" class="btn btn-primary" type="button" :disabled="checking" @click="check">
      {{ checking ? 'Checking…' : 'Check streaming payments' }}
    </button>
  </section>
</template>
