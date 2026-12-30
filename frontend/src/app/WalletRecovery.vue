<script setup lang="ts">
import { nextTick, onUnmounted, ref, useTemplateRef } from 'vue';
import type { WalletRecovery } from '../payments/wallet-recovery.js';
import type { MigrationQuote } from '../lib/wallet-migration.js';
import { formatSats } from '../lib/stream-terms.js';

const props = defineProps<{ recovery: WalletRecovery }>();
const status = ref(props.recovery.status());
onUnmounted(props.recovery.subscribe(() => { status.value = props.recovery.status(); }));

const dialog = useTemplateRef<HTMLDialogElement>('dialog');
const view = ref<'closed' | 'words' | 'restore' | 'migrate'>('closed');
const quote = ref<MigrationQuote>();
const shown = ref<string[]>([]);
const words = ref('');
const mint = ref(props.recovery.mintUrl);
const gapLimit = ref(2000);
const busy = ref(false);
// Undefined until the mint answers for the first time, which shows a moving bar without a value.
const progress = ref<number>();
const onProgress = (done: number, total: number) => { progress.value = Math.round(done / total * 100); };
const error = ref('');
const notice = ref('');

async function open(next: 'words' | 'restore' | 'migrate') {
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
async function startMigration() {
  if (busy.value) return;
  quote.value = undefined;
  await open('migrate');
  await checkFee();
}
async function checkFee() {
  progress.value = undefined;
  busy.value = true;
  error.value = '';
  try { quote.value = await props.recovery.quoteMigration(onProgress); }
  catch { error.value = 'Could not check the fee with the mint. Your sats have not moved.'; }
  finally { busy.value = false; }
}
async function migrate() {
  if (busy.value || !quote.value) return;
  progress.value = undefined;
  busy.value = true;
  error.value = '';
  try {
    const { moved, alreadySpent } = await props.recovery.migrate(quote.value.fee, onProgress);
    busy.value = false;
    close();
    notice.value = `${formatSats(moved)} sats are now covered by your recovery phrase.`
      + (alreadySpent ? ` ${formatSats(alreadySpent)} sats had already been spent and were removed from your balance.` : '');
  } catch {
    quote.value = undefined;
    error.value = 'Not finished. No sats were lost. If a pending preparation appears on this page, recover it, then try again.';
  } finally { busy.value = false; }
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
  <section id="wallet-recovery" class="card stack gap-10" :class="(status.phrase === 'unsaved' && status.hasFunds) || status.uncovered ? 'orange' : 'outline'" aria-labelledby="recovery-title">
    <h2 id="recovery-title" style="font-size: 18px">Wallet recovery</h2>
    <p v-if="status.phrase === 'missing'" class="small muted">A recovery phrase could not be saved in this browser. Your sats exist only here. Check browser storage and reload.</p>
    <p v-else-if="status.phrase === 'unsaved'" class="small" :class="{ muted: !status.hasFunds }">Your sats live only in this browser. Write down 12 words to recover them if you lose it.</p>
    <p v-else class="small muted">Your 12 words and the mint URL can recover this wallet on another device.</p>
    <p v-if="status.uncovered" id="uncovered" class="note amber">{{ formatSats(status.uncovered) }} sats are older than your recovery phrase, so it cannot restore them yet.</p>
    <div class="row gap-10">
      <button v-if="status.uncovered" type="button" class="btn btn-primary btn-sm" @click="startMigration">Cover older sats</button>
      <button v-if="status.phrase !== 'missing'" type="button" class="btn btn-sm" :class="status.phrase === 'unsaved' && !status.uncovered ? 'btn-primary' : 'btn-ghost'" @click="open('words')">Show recovery phrase</button>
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
      <template v-else-if="view === 'migrate'">
        <h2 id="recovery-dialog-title" style="font-size: 22px">Cover older sats</h2>
        <p class="small muted">The mint exchanges your older sats for new ones that your recovery phrase can restore. They stay in this wallet.</p>
        <div v-if="quote" class="kv">
          <div><span>Older sats</span><span>{{ formatSats(quote.amount + quote.fee + quote.alreadySpent + quote.notMoved) }} <span class="sat">S</span></span></div>
          <div v-if="quote.alreadySpent"><span>Already spent</span><span id="migration-spent">−{{ formatSats(quote.alreadySpent) }} <span class="sat">S</span></span></div>
          <div v-if="quote.notMoved"><span>Cannot move yet</span><span>−{{ formatSats(quote.notMoved) }} <span class="sat">S</span></span></div>
          <div><span>Mint fee</span><span id="migration-fee">−{{ formatSats(quote.fee) }} <span class="sat">S</span></span></div>
          <div><span>Covered after the exchange</span><span>{{ formatSats(quote.amount) }} <span class="sat">S</span></span></div>
        </div>
        <p v-if="quote?.alreadySpent" class="note amber">The mint already accepted {{ formatSats(quote.alreadySpent) }} of these sats, so they cannot be used again. An earlier version could keep showing them after an interrupted payment. They will be removed from your balance.</p>
        <p v-if="quote && !quote.amount && !quote.alreadySpent" class="note neutral">These sats cannot be exchanged now. They may be part of a payment in progress, or be worth less than the fee.</p>
        <div v-if="busy" class="stack gap-8">
          <div class="row between gap-12 small muted"><span id="migration-status" role="status">{{ quote ? 'Exchanging with the mint. Keep this tab open.' : 'Checking your sats with the mint…' }}</span><span class="mono">{{ progress === undefined ? '' : `${progress}%` }}</span></div>
          <progress id="migration-progress" aria-labelledby="migration-status" max="100" :value="progress"></progress>
        </div>
        <p v-if="error" class="error-text" role="alert">{{ error }}</p>
        <div class="row gap-10">
          <button type="button" class="btn btn-ghost" :disabled="busy" @click="close">Cancel</button>
          <button v-if="quote?.amount || quote?.alreadySpent" type="button" class="btn btn-primary grow" :disabled="busy" @click="migrate">{{ quote.amount ? 'Exchange' : 'Update balance' }}</button>
          <button v-else-if="error" type="button" class="btn btn-primary grow" :disabled="busy" @click="checkFee">Try again</button>
        </div>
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
        <div v-if="busy" class="stack gap-8">
          <p id="restore-status" class="small muted" role="status">Searching the mint. Keep this tab open, it can take a few minutes.</p>
          <progress aria-labelledby="restore-status"></progress>
        </div>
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
progress { appearance: none; width: 100%; height: 8px; border: 0; border-radius: 4px; overflow: hidden; background: var(--bg); }
progress::-webkit-progress-bar { background: var(--bg); }
progress::-webkit-progress-value { background: var(--orange); border-radius: 4px; transition: width .4s ease; }
progress::-moz-progress-bar { background: var(--orange); border-radius: 4px; }
progress:indeterminate { background: linear-gradient(90deg, var(--bg) 25%, var(--orange) 50%, var(--bg) 75%) 0 0 / 200% 100%; animation: sweep 1.4s linear infinite; }
progress:indeterminate::-webkit-progress-bar { background: transparent; }
progress:indeterminate::-moz-progress-bar { background: transparent; }
@keyframes sweep { from { background-position: 200% 0; } to { background-position: 0 0; } }
@media (prefers-reduced-motion: reduce) { progress:indeterminate { animation: none; } }
textarea { min-height: 96px; padding-block: 12px; resize: vertical; }
</style>
