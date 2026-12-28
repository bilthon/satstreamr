<script setup lang="ts">
import { nextTick, onUnmounted, ref, useTemplateRef } from 'vue';
import type { WalletRecovery } from '../payments/wallet-recovery.js';
import { formatSats } from '../lib/stream-terms.js';

const props = defineProps<{ recovery: WalletRecovery }>();
const status = ref(props.recovery.status());
onUnmounted(props.recovery.subscribe(() => { status.value = props.recovery.status(); }));

const dialog = useTemplateRef<HTMLDialogElement>('dialog');
const view = ref<'closed' | 'words' | 'restore'>('closed');
const shown = ref<string[]>([]);
const words = ref('');
const mint = ref(props.recovery.mintUrl);
const gapLimit = ref(2000);
const busy = ref(false);
const error = ref('');
const notice = ref('');

async function open(next: 'words' | 'restore') {
  notice.value = error.value = '';
  shown.value = next === 'words' ? props.recovery.words().split(' ') : [];
  view.value = next;
  await nextTick();
  dialog.value?.showModal();
}
function close() {
  if (busy.value) return;
  dialog.value?.close();
  view.value = 'closed';
  shown.value = [];
  words.value = '';
}
function confirmSaved() {
  try {
    props.recovery.confirmSaved();
    close();
  } catch { error.value = 'Could not save this in your browser. Your words are still valid.'; }
}
async function restore() {
  if (busy.value) return;
  busy.value = true;
  error.value = '';
  try {
    const result = await props.recovery.restore({ words: words.value, mint: mint.value, gapLimit: gapLimit.value });
    busy.value = false;
    close();
    notice.value = `Wallet restored: ${formatSats(result.restored)} sats.`
      + (result.pending ? ` Another ${formatSats(result.pending)} sats are in a payment the mint has not finished and were not added.` : '')
      + ' Stop using the wallet on your previous device.';
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : 'Could not restore the wallet.';
  } finally { busy.value = false; }
}
</script>

<template>
  <section id="wallet-recovery" class="card stack gap-10" :class="status.phrase === 'unsaved' && status.hasFunds ? 'orange' : 'outline'" aria-labelledby="recovery-title">
    <h2 id="recovery-title" style="font-size: 18px">Wallet recovery</h2>
    <p v-if="status.phrase === 'missing'" class="small muted">This wallet was created before recovery phrases, so its sats exist only in this browser. It gets a phrase once its balance is zero.</p>
    <p v-else-if="status.phrase === 'unsaved'" class="small" :class="{ muted: !status.hasFunds }">Your sats live only in this browser. Write down 12 words to recover them if you lose it.</p>
    <p v-else class="small muted">Your 12 words and the mint URL can recover this wallet on another device.</p>
    <div class="row gap-10">
      <button v-if="status.phrase !== 'missing'" type="button" class="btn btn-sm" :class="status.phrase === 'unsaved' ? 'btn-primary' : 'btn-ghost'" @click="open('words')">Show recovery phrase</button>
      <button v-if="status.canRestore" type="button" class="btn btn-ghost btn-sm" @click="open('restore')">Restore a wallet</button>
    </div>
    <p id="recovery-notice" class="note neutral" role="status" :hidden="!notice">{{ notice }}</p>
  </section>

  <dialog ref="dialog" class="modal" id="recovery" :hidden="view === 'closed'" aria-labelledby="recovery-dialog-title" @cancel.prevent="close">
    <button type="button" class="modal-backdrop" aria-label="Close recovery" tabindex="-1" @click="close"></button>
    <section class="modal-dialog orange">
      <template v-if="view === 'words'">
        <h2 id="recovery-dialog-title" style="font-size: 22px">Your recovery phrase</h2>
        <p class="small muted">Write down these 12 words in order, and the mint URL. Anyone who has them can take your sats. Satstreamr cannot recover them for you.</p>
        <ol id="recovery-words" class="well mono" translate="no"><li v-for="(word, i) in shown" :key="i">{{ word }}</li></ol>
        <div class="stack gap-4"><span class="small muted">Mint URL</span><code class="code-line" translate="no">{{ recovery.mintUrl }}</code></div>
        <p v-if="error" class="error-text" role="alert">{{ error }}</p>
        <button v-if="status.phrase === 'unsaved'" type="button" class="btn btn-primary" @click="confirmSaved">I wrote them down</button>
        <button type="button" class="btn btn-ghost" @click="close">Close</button>
      </template>
      <form v-else-if="view === 'restore'" class="stack gap-16" @submit.prevent="restore">
        <h2 id="recovery-dialog-title" style="font-size: 22px">Restore a wallet</h2>
        <p class="small muted">This replaces the empty wallet in this browser. Afterwards, stop using the wallet on your previous device.</p>
        <div class="field">
          <label for="restore-words">12 recovery words, in order</label>
          <textarea id="restore-words" v-model="words" class="input mono" rows="3" required autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false" :disabled="busy"></textarea>
        </div>
        <div class="field">
          <label for="restore-mint">Mint URL</label>
          <input id="restore-mint" v-model="mint" class="input" type="url" required autocomplete="off" spellcheck="false" :disabled="busy" />
        </div>
        <details class="small">
          <summary>Advanced options</summary>
          <div class="field" style="margin-top: 10px">
            <label for="restore-gap">Gap limit. Raise it if an earlier restore found fewer sats than expected. The search takes longer.</label>
            <input id="restore-gap" v-model.number="gapLimit" class="input" type="number" min="100" max="100000" step="100" required :disabled="busy" />
          </div>
        </details>
        <p class="small muted" role="status">{{ busy ? 'Searching the mint. Keep this tab open, it can take a few minutes.' : '' }}</p>
        <p v-if="error" class="error-text" role="alert">{{ error }}</p>
        <div class="row gap-10">
          <button type="button" class="btn btn-ghost" :disabled="busy" @click="close">Cancel</button>
          <button type="submit" class="btn btn-primary grow" :disabled="busy">{{ busy ? 'Restoring…' : 'Restore wallet' }}</button>
        </div>
      </form>
    </section>
  </dialog>
</template>

<style scoped>
ol { columns: 2; margin: 0; padding-left: 3em; line-height: 2; }
textarea { min-height: 96px; padding-block: 12px; resize: vertical; }
</style>
