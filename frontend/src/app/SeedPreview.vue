<script setup lang="ts">
import { onMounted, onUnmounted, ref, shallowRef } from 'vue';
import { createSeedDraft, revealPhrase, vaultStatus } from '../lib/seed-vault.js';

type Stage = { kind: ReturnType<typeof vaultStatus> }
  | { kind: 'write' | 'confirm'; draft: ReturnType<typeof createSeedDraft> }
  | { kind: 'revealed'; phrase: string };
const stage = shallowRef<Stage>({ kind: vaultStatus() });
const password = ref('');
const words = ref('');
const error = ref('');
const busy = ref(false);
let request = new AbortController();
let timeout: number | undefined;

function reset() {
  request.abort();
  request = new AbortController();
  window.clearTimeout(timeout);
  password.value = words.value = error.value = '';
  busy.value = false;
  stage.value = { kind: vaultStatus() };
}
function start() {
  try {
    stage.value = { kind: 'write', draft: createSeedDraft() };
    timeout = window.setTimeout(reset, 180_000);
  } catch { reset(); }
}
async function submit() {
  if (busy.value) return;
  const { signal } = request;
  const current = stage.value;
  busy.value = true;
  error.value = '';
  try {
    if (current.kind === 'confirm') {
      await current.draft.save(words.value, password.value, signal);
      if (!signal.aborted) reset();
    } else if (current.kind === 'locked') {
      const phrase = await revealPhrase(password.value);
      if (signal.aborted) return;
      stage.value = { kind: 'revealed', phrase };
      timeout = window.setTimeout(reset, 60_000);
    }
  } catch {
    if (!signal.aborted) error.value = current.kind === 'locked'
      ? 'Cannot unlock. Check your password and browser data.'
      : 'Not saved. Check the word order, password and browser storage.';
  } finally {
    if (!signal.aborted) {
      password.value = words.value = '';
      busy.value = false;
    }
  }
}
function hide() { if (document.hidden) reset(); }
onMounted(() => document.addEventListener('visibilitychange', hide));
onUnmounted(() => {
  document.removeEventListener('visibilitychange', hide);
  reset();
});
</script>

<template>
  <main class="container" style="max-width: 540px; padding-block: 8vh">
    <section class="card orange stack gap-16">
      <span class="eyebrow">Satstreamr · Regtest only</span>
      <h1>Test recovery phrase</h1>
      <p>This phrase does not back up your wallet. Never enter a real phrase here.</p>
      <button v-if="stage.kind === 'empty'" class="btn btn-primary" @click="start">Generate test phrase</button>
      <p v-else-if="stage.kind === 'unavailable'" role="alert">Vault unavailable. No data was replaced.</p>
      <template v-else-if="stage.kind === 'write' || stage.kind === 'revealed'">
        <p>{{ stage.kind === 'write' ? 'Write the words down in order. Setup expires in three minutes.' : 'Words hide after one minute.' }} Switching tabs hides them immediately.</p>
        <ol translate="no" class="mono">
          <li v-for="(word, i) in (stage.kind === 'revealed' ? stage.phrase : stage.draft.phrase).split(' ')" :key="i">{{ word }}</li>
        </ol>
        <button v-if="stage.kind === 'write'" class="btn btn-primary" @click="stage = { kind: 'confirm', draft: stage.draft }">I wrote them down</button>
      </template>
      <form v-else class="stack gap-12" @submit.prevent="submit">
        <label v-if="stage.kind === 'confirm'">Repeat the 12 test words in order
          <textarea class="input" v-model="words" required autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" />
        </label>
        <p v-else>Encrypted test phrase saved on this browser.</p>
        <label>Local password (12+ characters)
          <input class="input" v-model="password" type="password" :autocomplete="stage.kind === 'locked' ? 'current-password' : 'new-password'" required minlength="12" />
        </label>
        <p v-if="error" role="alert">{{ error }}</p>
        <button class="btn btn-primary" :disabled="busy">{{ stage.kind === 'locked' ? 'Show test phrase' : 'Encrypt and save' }}</button>
      </form>
      <button v-if="['write', 'confirm', 'revealed'].includes(stage.kind)" class="btn btn-outline" @click="reset">{{ stage.kind === 'revealed' ? 'Hide words' : 'Cancel' }}</button>
      <a href="/app">Back to app</a>
    </section>
  </main>
</template>

<style scoped>
ol { columns: 2; padding-left: 2em; line-height: 2; }
</style>
