<script setup lang="ts">
import { computed, ref } from 'vue';
import SessionTopup from './SessionTopup.vue';
import { formatElapsed, useRoom, type RoomServices } from './use-room.js';
import { TIP_SOUNDS, loadTipSound, playTipSound, previewTipSound, saveTipSound, type TipSoundPreference } from '../lib/tip-sound.js';

const props = defineProps<{
  services: RoomServices;
  search: string;
}>();

const {
  state: r,
  effectiveRate,
  feePercent,
  feeWarning,
  joinPerMinute,
  copyInvite,
  closeSummary,
  retryConnection,
  leaveFailedConnection,
  start,
  leave,
  acceptJoin,
  cancelJoin,
  invoiceChanged,
  payInvoice,
  finishCeremony,
  resumeMedia,
  topUp,
} = useRoom(props.services, props.search);

const topupOpen = ref(false);

const cashoutAvailable = computed(() => {
  const funds = r.cashoutFunds;
  if (!funds) return 0;
  return Math.max(0, (r.summarySats ?? 0) - funds.meltFee - funds.lightning);
});

const tipSound = ref(loadTipSound());
function setTipSound(preference: TipSoundPreference): void {
  tipSound.value = preference;
  saveTipSound(preference);
}
function toggleTipSound(): void {
  const muted = !tipSound.value.muted;
  setTipSound({ sound: tipSound.value.sound, muted });
  if (!muted) playTipSound();
}
const tipSoundChoice = computed({
  get: () => tipSound.value.muted ? 'off' : tipSound.value.sound,
  set(choice: string) {
    if (choice === 'off') {
      setTipSound({ sound: tipSound.value.sound, muted: true });
      return;
    }
    const sound = TIP_SOUNDS.find(entry => entry.id === choice)?.id;
    if (sound === undefined) return;
    setTipSound({ sound, muted: false });
    previewTipSound(sound);
  },
});
</script>

<template>
  <header class="app-bar">
    <div class="container wide inner" style="justify-content: flex-start">
      <a class="brand" href="/app">
        <span class="brand-mark"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#0a0b14" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="6 4 20 12 6 20 6 4" /></svg></span>
        Satstreamr
      </a>
      <span class="chip" :class="r.role === 'tutor' ? 'text-orange' : 'text-teal'" role="status">
        <span class="dot"></span>
        <span id="status">{{ r.status }}</span>
      </span>
      <span id="dc-status" class="mono muted tiny">payment channel: {{ r.dcStatus }}</span>
      <button id="exit-session-btn" type="button" class="btn btn-danger btn-sm ml-auto" :style="{ display: r.exitVisible ? 'inline-block' : 'none' }" @click="leave">{{ r.role === 'tutor' ? 'End stream' : 'Leave' }}</button>
    </div>
  </header>

  <main class="container wide row gap-24" style="flex: 1; width: 100%; align-items: flex-start; padding-block: clamp(16px, 3vw, 28px) 40px">
    <div class="stack gap-14" style="flex: 999 1 640px">
      <div class="stage">
        <video id="remote-video" ref="remoteVideo" autoplay playsinline></video>
        <div class="stage-label" v-show="!r.statsVisible && !r.inviteVisible">
          <span>{{ r.role === 'tutor' ? 'Your camera shows up here' : 'The stream shows up here' }}</span>
        </div>
        <div v-if="r.freePreview && r.freeRemaining > 0" id="free-preview" class="stage-chip text-teal" role="progressbar" aria-valuemin="0" :aria-valuenow="r.freeRemaining" :aria-valuemax="r.freePreview.totalSecs" aria-label="Free time left">
          <span>Free preview <span id="free-preview-remaining">{{ formatElapsed(r.freeRemaining) }}</span></span>
          <div class="free-preview-track"><div id="free-preview-fill" :class="{ warn: r.freeRemaining <= 10 }" :style="{ width: `${r.freeRemaining / r.freePreview.totalSecs * 100}%` }"></div></div>
        </div>

        <div v-if="r.mediaRecovery.kind !== 'idle'" id="media-recovery" class="stage-overlay" role="status">
          <div class="stage-card">
            <strong style="font-size: 20px">{{ r.mediaSource === 'screen' ? 'Share your screen again' : 'Restore your camera' }}</strong>
            <p class="muted">{{ r.mediaSource === 'screen' ? 'Your browser needs you to choose a screen again. Satstreamr will not open your camera instead.' : 'Camera access could not be restored. Allow access, then try again.' }}</p>
            <button id="restore-media-btn" class="btn btn-primary" type="button" :disabled="r.mediaRecovery.kind === 'requesting'" @click="resumeMedia">{{ r.mediaRecovery.kind === 'requesting' ? 'Waiting for permission…' : r.mediaSource === 'screen' ? 'Choose screen' : 'Try again' }}</button>
            <details v-if="r.mediaRecovery.kind === 'failed'"><summary>Technical details</summary><p>{{ r.mediaRecovery.message }}</p></details>
          </div>
        </div>

        <div id="payment-paused-banner" class="stage-overlay" :class="{ visible: r.paused && r.mintRecovery.kind !== 'grace' && !r.summaryVisible }" role="alert">
          <div class="stage-card">
            <strong style="font-size: 20px">{{ r.mintRecovery.kind === 'paused' ? 'Video paused' : 'Payments paused' }}</strong>
            <p class="muted">{{ r.mintRecovery.kind === 'paused' ? 'The mint has not confirmed the payment. Retrying the same payment; video will resume after confirmation.' : 'The mint did not confirm the last payment, so charging has stopped.' }}</p>
          </div>
        </div>

        <div v-if="r.fundingRemaining !== null && !r.summaryVisible" id="out-of-sats-overlay" class="stage-overlay" role="status">
          <div class="stage-card">
            <strong style="font-size: 20px">{{ r.role === 'viewer' ? 'Out of sats' : 'Your viewer ran out of sats' }}</strong>
            <p class="muted">{{ r.role === 'viewer' ? `The stream is paused. Top up within ${r.fundingRemaining} s to keep watching.` : `The stream is paused. Waiting ${r.fundingRemaining} s for them to top up.` }}</p>
            <button v-if="r.role === 'viewer'" class="btn btn-primary" type="button" @click="topupOpen = true">Top up</button>
            <button v-else class="btn btn-danger" type="button" @click="leave">End stream</button>
          </div>
        </div>

        <div v-if="r.statsVisible && r.videoDelivery !== 'live' && r.fundingRemaining === null && !r.summaryVisible && r.connection.kind === 'connected' && !r.paused" id="video-delivery-overlay" class="stage-overlay" role="status">
          <div class="stage-card">
            <strong style="font-size: 20px">{{ r.videoDelivery === 'disconnected' ? 'Connection interrupted' : r.videoDelivery === 'waiting' ? 'Waiting for video' : 'Video interrupted' }}</strong>
            <p class="muted">New payments are paused. They'll resume automatically when video returns.</p>
          </div>
        </div>

        <div id="reconnect-overlay" class="stage-overlay" :style="{ display: r.connection.kind === 'recovering' && !r.summaryVisible ? 'flex' : 'none' }" role="status">
          <div class="stage-card">
            <strong style="font-size: 20px">Reconnecting</strong>
            <p class="muted">The connection dropped. Trying to restore video and payments for up to 30 seconds. No new payments are being sent.</p>
          </div>
        </div>

        <div v-if="r.connection.kind === 'failed' && !r.summaryVisible" id="connection-failed-overlay" class="stage-overlay" role="alert">
          <div class="stage-card">
            <h2 style="font-size: 20px">Connection lost</h2>
            <p class="muted">{{ r.connection.reason }}</p>
            <p class="small muted">No new payments are being sent. Any pending payment remains saved.</p>
            <button v-if="r.connection.retryable" id="retry-connection-btn" ref="retryConnectionButton" class="btn btn-primary" type="button" @click="retryConnection">Retry connection</button>
            <button id="leave-failed-connection-btn" ref="leaveFailedConnectionButton" class="btn btn-ghost" type="button" @click="leaveFailedConnection">Back to app</button>
          </div>
        </div>

        <div id="session-summary-overlay" :class="{ visible: r.summaryVisible }" role="dialog" aria-modal="true" aria-labelledby="summary-title">
          <div id="session-summary-card" class="stage-card plain" style="background: var(--surface); gap: 16px">
            <strong id="summary-title" style="font-size: 22px">Session ended</strong>
            <div class="kv">
              <div><span>Duration</span><span id="summary-duration">{{ r.summaryDuration }}</span></div>
              <div><span>Total <span class="sat">S</span> exchanged</span><span id="summary-sats">{{ r.summarySats ?? '—' }}</span></div>
              <template v-if="r.cashoutFunds">
                <div><span>Melt fee</span><span id="summary-melt-fee">−{{ r.cashoutFunds.meltFee }} <span class="sat">S</span></span></div>
                <div><span>Lightning reserve</span><span id="summary-lightning">−{{ r.cashoutFunds.lightning }} <span class="sat">S</span></span></div>
                <div><span>Available</span><span id="summary-available">{{ r.cashoutFunds.estimated ? '~' : '' }}{{ cashoutAvailable }} <span class="sat">S</span></span></div>
              </template>
            </div>
            <div id="cashout-section" class="stack gap-10">
              <h3 style="font-size: 16px">Cash out to Lightning</h3>
              <div class="row gap-8" id="invoice-input-row">
                <input class="input" type="text" id="invoice-input" v-model="r.invoice" placeholder="lnbc… or lntb…" @input="invoiceChanged" />
                <span id="invoice-countdown" class="mono tiny" :class="{ 'text-red': r.invoiceUrgent }">{{ r.invoiceCountdown }}</span>
              </div>
              <button id="pay-invoice-btn" type="button" class="btn btn-primary" :disabled="r.cashoutDisabled" @click="payInvoice">Pay invoice</button>
              <div id="cashout-status" :class="{ 'text-red': r.cashoutError }"><template v-if="r.cashoutAmount !== null">Paying {{ r.cashoutAmount }} <span class="sat">S</span></template><template v-else>{{ r.cashoutStatus }}</template></div>
            </div>
            <button id="summary-close-btn" type="button" class="btn btn-ghost" @click="closeSummary">Back to app</button>
          </div>
        </div>

        <div class="self-view" id="self-view">
          <video id="local-video" ref="localVideo" muted autoplay playsinline></video>
        </div>
      </div>

      <div v-if="r.role === 'tutor'" class="toolbar" role="toolbar" aria-label="Call controls">
        <label class="row center gap-8 small muted ml-auto">Payment sound
          <button id="tip-sound-mute" type="button" class="ctrl" :aria-label="tipSound.muted ? 'Unmute tip sound' : 'Mute tip sound'" :aria-pressed="tipSound.muted" @click="toggleTipSound">{{ tipSound.muted ? 'Muted' : 'On' }}</button>
          <select id="tip-sound-choice" class="input" aria-label="Tip sound" v-model="tipSoundChoice">
            <option v-for="sound in TIP_SOUNDS" :key="sound.id" :value="sound.id">{{ sound.label }}</option>
            <option value="off">Off</option>
          </select>
        </label>
      </div>
    </div>

    <aside class="stack gap-16" style="flex: 1 1 340px">
      <section v-if="r.mintRecovery.kind === 'grace' && r.fundingRemaining === null && !r.summaryVisible" id="mint-grace-status" class="card orange stack gap-8">
        <h2 class="small">Payments paused</h2>
        <p role="status" class="small muted">The mint has not confirmed the payment. Video continues while we retry. No new payments are being sent.</p>
        <p role="timer" aria-live="off" class="mono small">Video pauses in {{ r.mintRecovery.remaining }} s.</p>
      </section>
      <section id="rate-config" class="card orange stack gap-16" v-show="r.rateVisible">
        <h2 style="font-size: 22px">Set your price</h2>
        <p class="small muted">Or set this on Go live before opening the session. These terms are fixed once the session starts.</p>
        <label class="field">
          <span class="small muted">Sats per payment</span>
          <input class="input" type="number" id="rate-sats-input" v-model="r.rateSats" min="1" />
        </label>
        <label class="field">
          <span class="small muted">Interval (seconds)</span>
          <input class="input" type="number" id="rate-interval-input" v-model="r.rateInterval" min="5" />
        </label>
        <label class="field">
          <span class="small muted">Free at the start (seconds)</span>
          <input class="input" type="number" id="free-seconds-input" v-model="r.freeSeconds" min="0" />
        </label>
        <div class="kv">
          <div>
            <span>Per minute</span>
            <span><strong id="effective-rate-display">{{ effectiveRate }}</strong> <span class="sat">S</span></span>
          </div>
          <div>
            <span>Fee overhead</span>
            <span id="fee-overhead-display" :class="{ 'text-amber': feeWarning }">
              <template v-if="r.feeUnavailable">unavailable</template>
              <template v-else-if="r.receiptFee === 0">none</template>
              <template v-else>~{{ r.receiptFee }} <span class="sat">S</span>/cycle (~{{ feePercent }}%)</template>
            </span>
          </div>
        </div>
        <button id="fee-info-btn" type="button" class="btn-link tiny" @click="r.feeInfoOpen = !r.feeInfoOpen">{{ r.feeInfoOpen ? 'Hide fee details' : 'Fee details' }}</button>
        <div id="fee-info-panel" class="note neutral" :class="{ open: r.feeInfoOpen }">
          Each payment cycle, the viewer sends a Cashu token which the streamer swaps with the mint to claim. This swap incurs a small fee. Larger payments per cycle reduce the fee overhead percentage.
        </div>
        <button id="start-session-btn" type="button" class="btn btn-primary" :disabled="r.startDisabled" @click="start">Start session</button>
      </section>

      <div id="tutor-stats" class="hero-stat orange" :style="{ display: r.role === 'tutor' && r.statsVisible ? 'flex' : 'none' }">
        <span class="eyebrow">Earned this session</span>
        <span class="v text-orange" id="sats-received" :key="r.paymentAnimation">{{ r.satsReceived }}<span v-if="r.paymentFloat !== null" class="payment-float">+{{ r.paymentFloat }} <span class="sat">S</span></span></span>
        <span>Session time <span id="elapsed-time" class="mono">{{ r.elapsed }}</span></span>
        <span id="chunk-indicator" :key="r.chunkAnimation" :class="{ pulse: r.chunkPulse }"></span>
      </div>

      <section v-if="r.role === 'tutor'" id="invite-section" class="card orange" :style="{ display: r.inviteVisible ? 'block' : 'none' }" aria-labelledby="invite-title">
        <div class="stack gap-14">
          <h2 id="invite-title" style="font-size: 18px">Invite link</h2>
          <div class="stack gap-4">
            <span class="tiny muted">Session code, if you're telling them out loud</span>
            <span id="invite-session-id" class="mono" style="font-size: 32px; font-weight: 700; letter-spacing: .12em">{{ r.inviteId }}</span>
          </div>
          <div class="row gap-8" style="flex-wrap: nowrap">
            <code id="invite-url" class="code-line">{{ r.inviteUrl }}</code>
            <button id="copy-invite-btn" type="button" class="btn btn-primary btn-sm" @click="copyInvite">{{ r.inviteCopied ? 'Copied' : 'Copy link' }}</button>
          </div>
        </div>
      </section>

      <div id="viewer-stats" class="hero-stat" :class="{ amber: r.lowFunds !== 'normal' }" :style="{ display: r.role === 'viewer' && r.statsVisible ? 'flex' : 'none' }">
        <span class="eyebrow teal">Balance</span>
        <span id="budget-display" class="v" :class="{ warning: r.lowFunds === 'warning', countdown: r.lowFunds === 'countdown' }"><template v-if="r.budget !== null">{{ r.budget }} <span class="sat">S</span></template><template v-else>—</template></span>
        <span id="est-duration-display">{{ r.duration }}</span>
        <div id="budget-low-banner" :class="{ 'warning-phase': r.lowFunds === 'warning', 'countdown-phase': r.lowFunds === 'countdown' }">
          <span id="budget-low-text">{{ r.lowFunds === 'countdown' ? 'Ending in' : 'Low balance. Top up to keep watching.' }}</span>
          <span id="countdown-display"><template v-if="r.countdown !== null"><span class="count-digit" :key="r.countdown">{{ r.countdown }}</span>s</template></span>
        </div>
      </div>

      <template v-if="r.role === 'viewer' && r.statsVisible && !r.summaryVisible">
        <SessionTopup v-if="topupOpen" :rate="r.joinRate" :interval="r.joinInterval" :deposit="topUp" @close="topupOpen = false" />
        <button v-else id="session-topup-btn" class="btn btn-outline-teal" type="button" @click="topupOpen = true">{{ r.lowFunds === 'normal' ? 'Top up' : 'Top up without leaving' }}</button>
      </template>

      <p id="error" class="note neutral" :style="{ display: r.error ? 'block' : 'none' }">{{ r.error }}</p>
    </aside>
  </main>

  <div id="go-live-overlay" class="ceremony" :class="{ visible: r.goLive, 'fade-out': r.goLiveFade }" role="status" aria-live="assertive" @animationend.self="finishCeremony">
    <div id="go-live-count" class="count"><span v-if="r.goLiveDigit !== null" class="count-digit" :key="r.goLiveDigit">{{ r.goLiveDigit }}</span></div>
    <div id="go-live-label" class="label" :class="{ visible: r.goLiveLabel }">GO LIVE</div>
  </div>

  <div id="join-confirm-overlay" class="stack" :class="{ hidden: !r.joinVisible }" role="alertdialog" aria-modal="true" aria-labelledby="join-confirm-title">
    <div class="stage-card plain" style="width: min(440px, 100%)">
      <h2 id="join-confirm-title" style="font-size: 22px">Confirm join</h2>
      <p id="join-confirm-free" v-show="r.joinFreeSeconds > 0">Free for {{ r.joinFreeSeconds }}s, then the rate below.</p>
      <p class="muted">The streamer is charging:</p>
      <p id="join-confirm-rate"><strong>{{ r.joinRate }}</strong> <span class="sat">S</span> every <strong>{{ r.joinInterval }}</strong>s</p>
      <p id="join-confirm-rate-per-min" class="muted"><template v-if="joinPerMinute">= {{ joinPerMinute }} <span class="sat">S</span>/min</template></p>
      <div class="kv">
        <div><span>Your balance</span><span id="join-confirm-balance">{{ r.joinBalance.toLocaleString() }} <span class="sat">S</span></span></div>
        <div><span>Watch time</span><span id="join-confirm-duration"><span v-if="r.joinBalance === 0" class="text-amber">{{ r.joinDuration }}</span><template v-else>{{ r.joinDuration }}</template></span></div>
        <div><span>Mint</span><code id="join-confirm-mint">{{ r.joinMint }}</code></div>
      </div>
      <p class="tiny muted">You will only be charged after you accept and the session starts. Cancel to return home. Nothing will be charged.</p>
      <div class="row gap-10">
        <button id="join-confirm-cancel" type="button" class="btn btn-ghost" @click="cancelJoin">Cancel</button>
        <button id="join-confirm-accept" ref="joinAccept" type="button" class="btn btn-teal" @click="acceptJoin">Accept and join</button>
      </div>
    </div>
  </div>

  <div id="mint-mismatch-overlay" :class="{ hidden: !r.mismatch }" role="alertdialog" aria-modal="true" aria-labelledby="mint-mismatch-title">
    <div class="stage-card red" style="width: min(440px, 100%)">
      <h2 id="mint-mismatch-title">Mint mismatch</h2>
      <p>This session requires mint: <code id="session-mint-url">{{ r.sessionMint }}</code></p>
      <p>Your configured mint: <code id="local-mint-url">{{ services.mintUrl }}</code></p>
      <p>Reload to get the latest version of Satstreamr, then ask the streamer for a new link.</p>
    </div>
  </div>

  <div id="toast-container">
    <Transition name="room-toast">
      <div v-if="r.toast" class="toast toast-warning toast-visible note amber" role="alert">Your wallet is empty. Fund your wallet before joining a session.</div>
    </Transition>
  </div>
</template>
