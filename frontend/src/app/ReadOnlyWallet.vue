<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue';
import { getBalance } from '../lib/wallet-store.js';
import type { WalletAccess } from '../lib/wallet-ownership.js';

defineProps<{ reason: Exclude<WalletAccess, 'owner'> }>();
const balance = ref<number | null>(null);
function refresh(): void {
  try { balance.value = getBalance(); }
  catch { balance.value = null; }
}
function retry(): void { window.location.reload(); }
onMounted(() => {
  window.addEventListener('storage', refresh);
  window.addEventListener('focus', refresh);
  refresh();
});
onUnmounted(() => {
  window.removeEventListener('storage', refresh);
  window.removeEventListener('focus', refresh);
});
</script>

<template>
  <main class="container" id="wallet-readonly">
    <section class="card orange stack gap-14">
      <span class="text-orange">Satstreamr · Read only</span>
      <h1>{{ reason === 'occupied' ? 'Wallet in use in another tab' : 'Wallet access unavailable' }}</h1>
      <p role="status" id="readonly-balance">{{ balance === null ? 'Balance unavailable' : `Available balance: ${balance.toLocaleString('en-US')} sats` }}</p>
      <p v-if="reason === 'occupied'">Use the other tab for payments and sessions. To continue here, close that tab first, then try again.</p>
      <p v-else>Payments and sessions require secure browser access to Web Locks. Use HTTPS and a supported browser. Do not clear your wallet data.</p>
      <button type="button" class="btn btn-primary" @click="retry">Try again</button>
    </section>
  </main>
</template>

<style scoped>
main { max-width: 600px; margin-block: 10vh; }
h1 { font-size: 1.6rem; line-height: 1.2; }
</style>
