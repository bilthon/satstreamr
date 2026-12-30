<script setup lang="ts">
import { useTemplateRef, watchEffect } from 'vue';
import type { HomeWallet } from '../payments/home-wallet.js';
import type { WalletRecovery as Recovery } from '../payments/wallet-recovery.js';
import WalletRecovery from './WalletRecovery.vue';
import StreamPayments from './StreamPayments.vue';
import { useHome } from './use-home.js';
import { amountForMinutes, minutesCovered, perMinute, perHour, formatSats } from '../lib/stream-terms.js';

const buildStamp = __BUILD_STAMP_LABEL__;

const props = defineProps<{
  wallet: HomeWallet;
  recovery?: Recovery;
  navigate: (url: string) => void;
  search: string;
  mintUrl: string;
}>();

const {
  state: h,
  retryPreparation,
  retryDeposits,
  checkWithdrawal,
  terms,
  affordability,
  visibleHistory,

  openWallet,
  closeWallet,
  setWalletPanel,
  resetAndFocus,
  generateInvoice,
  copy,
  payInvoice,
  withdrawBlocked,
  withdrawInvoiceInputChanged,

  openConfirm,
  closeConfirm,
  setTopQuick,
  topAmount,
  topCustomInput,
  goToTopup,
  getTopupInvoice,
  depositToJoin,
  acceptJoin,

  startStreaming,
  join,
  showMoreHistory,
  formatDate,
  formatDuration,
} = useHome(props.wallet, props.navigate, props.search, props.mintUrl);

const quickChoices = [10, 30, 60] as const;
const walletDialog = useTemplateRef<HTMLDialogElement>('walletDialog');
const confirmDialog = useTemplateRef<HTMLDialogElement>('confirmDialog');
watchEffect(() => {
  for (const [dialog, open] of [[walletDialog.value, h.walletOpen], [confirmDialog.value, h.confirmOpen]] as const) {
    if (!dialog) continue;
    if (open && !dialog.open) dialog.showModal();
    else if (!open && dialog.open) dialog.close();
  }
}, { flush: 'post' });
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
        <button type="button" class="wallet-btn" id="wallet-btn" aria-haspopup="dialog" @click="openWallet()">
          <img src="/cashu-nut.png" alt="" width="14" height="16" style="image-rendering: pixelated" />
          <span class="muted" style="font-weight: 600">Wallet</span>
          <span class="mono" id="bar-balance">{{ formatSats(h.wallet.balance) }} <span class="sat">S</span></span>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#f7931a" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9" /></svg>
        </button>
      </div>
    </div>
  </header>

  <main class="container stack gap-28" style="padding-block: clamp(24px, 5vw, 40px) 80px">
    <section v-if="h.wallet.pendingWithdrawal" id="pending-withdrawal" class="card orange stack gap-10">
      <h2>Pending Lightning withdrawal</h2>
      <p>{{ h.wallet.pendingWithdrawal.amount }} sats requested. {{ h.wallet.pendingWithdrawal.reserved }} sats reserved until the mint confirms payment and change. Do not pay again.</p>
      <button type="button" class="btn btn-primary" :disabled="h.checkingWithdrawal || h.withdrawBusy" @click="checkWithdrawal">Check withdrawal</button>
    </section>
    <p v-if="h.withdrawalNotice" id="withdrawal-notice" role="status">{{ h.withdrawalNotice }}</p>
    <section v-if="h.wallet.pendingDeposits" id="pending-deposits" class="card orange stack gap-10">
      <h2>Pending Lightning deposits</h2>
      <p>{{ h.wallet.pendingDeposits.count }} pending · {{ formatSats(h.wallet.pendingDeposits.amount) }} sats not yet credited.</p>
      <p role="status">{{ h.depositRecovery === 'checking' ? 'Checking with the mint…' : 'Unpaid invoices and deposits awaiting confirmation appear here. If you already paid, do not pay again.' }}</p>
      <button type="button" class="btn btn-primary" :disabled="h.depositRecovery === 'checking'" @click="retryDeposits">Check deposits</button>
    </section>
    <StreamPayments :wallet="props.wallet" />
    <section v-if="h.wallet.reservedPreparationSats" id="pending-preparation" class="card orange stack gap-10">
      <h2>Wallet preparation pending</h2>
      <p>{{ formatSats(h.wallet.reservedPreparationSats) }} sats are reserved and excluded from your balance until the mint confirms the swap.</p>
      <p role="status" v-if="h.preparationRecovery === 'pending'">Still waiting for confirmation. Your recovery data is saved. Try again later.</p>
      <button type="button" class="btn btn-primary" :disabled="h.preparationRecovery === 'checking'" @click="retryPreparation">{{ h.preparationRecovery === 'checking' ? 'Checking…' : 'Recover preparation' }}</button>
    </section>
    <div class="row gap-20">
      <section class="card action-card">
        <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#f7931a" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M23 7l-7 5 7 5V7z" /><rect x="1" y="5" width="15" height="14" rx="2" /></svg>
        <h2 style="font-size: 24px">Go live</h2>
        <p>Share your camera or screen and earn per minute. You'll set your rate and get an invite link on the next screen. No balance needed.</p>
        <button class="btn btn-primary" id="start-streaming-btn" type="button" style="margin-top: auto; align-self: flex-start" @click="startStreaming">Start streaming</button>
      </section>

      <section class="card action-card" id="join-card" :class="{ teal: !!h.activeInvite }">
        <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#10d9a0" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7" /><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7" /></svg>
        <h2 style="font-size: 24px">Join a stream</h2>
        <label for="session-id-input">Paste the invite link or session ID the streamer sent you.</label>
        <form class="row gap-10" id="join-form" style="margin-top: auto; flex-wrap: nowrap" novalidate @submit.prevent="join">
          <input
            class="input"
            id="session-id-input"
            ref="sessionInput"
            type="text"
            autocomplete="off"
            spellcheck="false"
            placeholder="https://satstreamr.com/app?join=..."
            style="font-size: 14px"
            :aria-invalid="h.joinError ? 'true' : 'false'"
            v-model="h.sessionId"
            @input="h.joinError = ''"
          />
          <button class="btn" :class="h.activeInvite ? 'btn-teal' : 'btn-outline-teal'" id="join-btn" type="submit">Join</button>
        </form>
        <p class="error-text" id="join-error" role="alert" :hidden="!h.joinError">{{ h.joinError }}</p>
        <div class="invite-box" id="invite-box" :hidden="!h.activeInvite">
          <template v-if="h.activeInvite && terms">
            <span class="eyebrow teal" style="font-size: 12px">From your invite link</span>
            <div class="kv compact">
              <div><span>Rate</span><span>{{ formatSats(terms.rateSats) }} <span class="sat">S</span> / {{ terms.intervalSeconds }} s</span></div>
              <div><span>Free preview</span><span>{{ terms.freePreviewSeconds ? `First ${terms.freePreviewSeconds} s` : 'None' }}</span></div>
              <div><span>Mint</span><span>{{ h.mintUrl }}</span></div>
              <div><span>Your balance covers</span><span>~{{ minutesCovered(h.wallet.balance, terms) }} min</span></div>
            </div>
          </template>
        </div>
      </section>
    </div>

    <WalletRecovery v-if="props.recovery" :recovery="props.recovery" />

    <section class="card outline stack gap-4" aria-labelledby="hist-title">
      <div class="row between gap-12" style="align-items: baseline; margin-bottom: 10px">
        <h2 id="hist-title" style="font-size: 18px">Recent sessions</h2>
        <span class="tiny muted" id="hist-count">{{ h.history.length ? `Showing ${visibleHistory.length} of ${h.history.length}` : '' }}</span>
      </div>
      <p class="muted small" id="hist-empty" :hidden="h.history.length > 0" style="padding: 20px 0; border-top: 1px solid rgba(255,255,255,.06)">No sessions yet. The streams you watch or host will show up here.</p>
      <div id="hist-list">
        <div v-for="(record, index) in visibleHistory" :key="index" class="history-row">
          <span class="date">{{ formatDate(record.startedAt) }}</span>
          <span class="badge" :class="record.role.toLowerCase() === 'tutor' ? 'earned' : 'spent'">{{ record.role.toLowerCase() === 'tutor' ? 'Earned' : 'Spent' }}</span>
          <span class="dur">{{ formatDuration(record.durationSeconds) }}</span>
          <span class="amt" :style="{ color: record.role.toLowerCase() === 'tutor' ? 'var(--teal)' : 'var(--ink)' }">{{ record.role.toLowerCase() === 'tutor' ? '+' : '−' }}{{ formatSats(record.totalSats) }} <span class="sat">S</span></span>
        </div>
      </div>
      <button
        type="button"
        class="btn btn-ghost"
        id="hist-more"
        style="margin-top: 8px; align-self: center; min-width: 220px"
        :hidden="h.history.length - h.shown <= 0"
        @click="showMoreHistory"
      >Show {{ Math.min(5, h.history.length - h.shown) }} more</button>
    </section>
  </main>

  <footer class="site-footer">
    <div class="container inner">
      <a href="/">← satstreamr.com</a>
      <div class="links">
        <a class="ext" href="https://github.com/bilthon/satstreamr" target="_blank" rel="noopener">GitHub</a>
        <a class="ext" href="https://njump.me/npub1qqqqqzwwsdha2f5fvel4gtj02rgnw9syyuv4hqywg8unucgc9e3qxsll4h" target="_blank" rel="noopener">Nostr</a>
      </div>
    </div>
    <span class="build-stamp tiny muted">{{ buildStamp }}</span>
  </footer>

  <!-- ============ Wallet modal ============ -->
  <dialog class="modal" id="wallet" ref="walletDialog" :hidden="!h.walletOpen" aria-labelledby="wallet-title" @cancel.prevent="closeWallet">
    <button type="button" class="modal-backdrop" aria-label="Close wallet" tabindex="-1" @click="closeWallet"></button>
    <section class="modal-dialog orange" style="max-width: 440px">
      <div class="row center gap-12">
        <h2 id="wallet-title" class="eyebrow muted">Wallet</h2>
        <span class="row center gap-8 tiny text-cashu ml-auto"><img src="/cashu-nut.png" alt="" width="12" height="14" style="image-rendering: pixelated" />Cashu ecash</span>
        <button type="button" class="icon-btn" id="wallet-close-btn" aria-label="Close wallet" @click="closeWallet"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg></button>
      </div>
      <div class="balance-big" id="w-balance">{{ formatSats(h.wallet.balance) }} <span class="sat" style="font-size: 38px">S</span></div>
      <p class="note neutral" id="w-empty" :hidden="h.wallet.balance !== 0">Deposit sats to watch streams. Going live doesn't need a balance.</p>
      <div class="row gap-10" style="flex-wrap: nowrap">
        <button type="button" class="btn grow" id="wallet-deposit-btn" :class="h.walletPanel === 'deposit' ? 'btn-primary' : 'btn-outline'" :aria-pressed="h.walletPanel === 'deposit'" @click="setWalletPanel('deposit')">Deposit</button>
        <button type="button" class="btn grow" id="wallet-withdraw-btn" :class="h.walletPanel === 'withdraw' ? 'btn-primary' : 'btn-outline'" :aria-pressed="h.walletPanel === 'withdraw'" @click="setWalletPanel('withdraw')">Withdraw</button>
      </div>

      <!-- Deposit: form -> invoice -> paid -->
      <div class="well stack gap-10" id="dep" ref="depositPanel" :hidden="h.walletPanel !== 'deposit'">
        <div class="stack gap-10" id="dep-form" :hidden="!!h.invoice || h.celebrating">
          <label for="deposit-amount-input" class="small muted">Amount to deposit</label>
          <div class="row gap-10" style="flex-wrap: nowrap">
            <input class="input" id="deposit-amount-input" ref="depositAmountInput" type="text" inputmode="numeric" placeholder="1000" style="background: var(--surface)" v-model="h.amount" />
            <button type="button" class="btn btn-primary btn-sm" id="deposit-generate-btn" :disabled="h.depositBusy" @click="generateInvoice">Get invoice</button>
          </div>
          <p class="error-text tiny" id="dep-err" role="alert" :hidden="!h.depositMessage || h.depositVariant === 'waiting'">{{ h.depositMessage }}</p>
          <span class="tiny muted">Pay it from any Lightning wallet. It turns into ecash here.</span>
        </div>
        <div class="stack gap-10" id="dep-invoice" :hidden="!h.invoice">
          <span class="small muted">Pay {{ formatSats(Number(h.amount) || 0) }} <span class="sat">S</span> with any Lightning wallet</span>
          <div class="qr" style="align-self: center"><canvas ref="qrCanvas" aria-label="Lightning invoice QR code"></canvas></div>
          <div class="row gap-8" style="flex-wrap: nowrap"><code class="code-line" style="background: var(--surface)">{{ h.invoice }}</code><button type="button" class="btn btn-ghost btn-sm" id="deposit-copy-btn" @click="copy('invoice')">{{ h.invoiceCopied ? 'Copied!' : 'Copy' }}</button></div>
          <div class="row between center small muted"><span class="row center gap-8"><span class="dot pulse text-orange"></span>Waiting for payment…</span><button type="button" class="btn-link" id="deposit-reset-btn" @click="resetAndFocus">Cancel</button></div>
        </div>
        <div class="stack gap-10" id="dep-paid" :hidden="!h.celebrating">
          <p class="ok-text row center gap-8" style="font-size: 15px"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12" /></svg><span>Received {{ formatSats(h.depositedAmount) }} <span class="sat">S</span>. Your balance is updated.</span></p>
          <button type="button" class="btn btn-ghost btn-sm" style="align-self: flex-start" @click="resetAndFocus">Deposit more</button>
        </div>
        <canvas v-if="h.confetti" ref="confettiCanvas" class="deposit-confetti-canvas"></canvas>
      </div>

      <!-- Withdraw: form -> done -->
      <div class="well stack gap-10" id="wd" :hidden="h.walletPanel !== 'withdraw'">
        <div class="stack gap-10" id="wd-form" :hidden="h.withdrawStatus?.variant === 'success'">
          <label for="withdraw-invoice-input" class="small muted">Paste a Lightning invoice</label>
          <input class="input" id="withdraw-invoice-input" ref="withdrawInvoiceInput" type="text" placeholder="lnbc..." style="background: var(--surface)" v-model="h.withdrawInvoice" :aria-invalid="withdrawBlocked" aria-describedby="wd-err" @input="withdrawInvoiceInputChanged" />
          <span v-if="!withdrawBlocked" class="tiny muted">You can withdraw about {{ formatSats(Math.max(0, h.estimate?.maxAmount ?? 0)) }} <span class="sat">S</span> after mint and routing fees.</span>
          <p
            class="tiny"
            :class="h.withdrawStatus?.variant === 'error' || h.withdrawStatus?.variant === 'warning' ? 'error-text' : 'muted'"
            id="wd-err"
            role="alert"
            :hidden="!h.withdrawStatus || h.withdrawStatus.variant === 'success'"
          >{{ h.withdrawStatus?.message }}</p>
          <button type="button" class="btn btn-primary btn-sm" id="withdraw-pay-btn" :disabled="h.withdrawBusy || withdrawBlocked || !!h.wallet.pendingWithdrawal" @click="payInvoice">{{ h.withdrawBusy ? 'Paying…' : 'Pay invoice' }}</button>
        </div>
        <div class="stack gap-10" id="wd-done" :hidden="h.withdrawStatus?.variant !== 'success'">
          <p class="ok-text row center gap-8" style="font-size: 15px"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12" /></svg><span>{{ h.withdrawStatus?.message }}</span></p>
          <button type="button" class="btn btn-ghost btn-sm" style="align-self: flex-start" @click="setWalletPanel('withdraw')">Done</button>
        </div>
      </div>

      <div class="stack gap-10 small" style="border-top: 1px solid rgba(255,255,255,.07); padding-top: 14px">
        <div class="row between gap-12 muted"><span>Mint</span><span class="mono" style="color: var(--ink)">{{ h.mintUrl }}</span></div>
        <button type="button" class="btn-link" id="tok-toggle" :aria-expanded="h.detailsOpen" style="align-self: flex-start" @click="h.detailsOpen = !h.detailsOpen">{{ h.detailsOpen ? 'Hide token details' : 'Show token details' }}</button>
        <div class="kv compact mono" id="tok-list" :hidden="!h.detailsOpen">
          <div v-if="!h.wallet.cashu.proofCount"><span>No tokens</span><span></span></div>
          <div v-for="group in h.wallet.cashu.denominations" :key="group.amount"><span>{{ formatSats(group.amount) }} <span class="sat">S</span></span><span>× {{ group.count }}</span></div>
        </div>
      </div>
    </section>
  </dialog>

  <!-- ============ Join confirmation modal ============ -->
  <dialog class="modal" id="confirm" ref="confirmDialog" :hidden="!h.confirmOpen" aria-labelledby="confirm-title" @cancel.prevent="closeConfirm">
    <button type="button" class="modal-backdrop" aria-label="Cancel" tabindex="-1" @click="closeConfirm"></button>
    <section class="modal-dialog teal">
      <template v-if="terms">
        <!-- Step 1: terms -->
        <div class="stack gap-20" id="cstep-confirm" :hidden="h.confirmStep !== 'confirm'">
          <div class="stack gap-6"><span class="eyebrow teal" style="font-size: 12px">Before you join</span><h2 id="confirm-title" style="font-size: 26px">Here's what this stream costs</h2></div>
          <div class="price-hero">
            <div class="big">{{ formatSats(terms.rateSats) }} <span class="sat">S</span> <span class="muted" style="font-size: 20px; font-weight: 500">every</span> {{ terms.intervalSeconds }} s</div>
            <div class="mono small muted">= {{ formatSats(perMinute(terms)) }} <span class="sat">S</span>/min · {{ formatSats(perHour(terms)) }} <span class="sat">S</span>/hour</div>
            <span class="chip teal" style="margin-top: 8px" :hidden="!terms.freePreviewSeconds">First {{ terms.freePreviewSeconds }} s free</span>
          </div>
          <div class="kv">
            <div><span>Your balance</span><span>{{ formatSats(h.wallet.balance) }} <span class="sat">S</span></span></div>
            <div><span>Enough for</span><span :style="{ color: affordability !== 'join' ? 'var(--amber)' : '' }">{{ affordability === 'deposit' ? 'Nothing yet' : `~${minutesCovered(h.wallet.balance, terms)} min${terms.freePreviewSeconds ? ` + ${terms.freePreviewSeconds} s free` : ''}` }}</span></div>
            <div><span>Mint</span><span style="font-size: 13px">{{ h.mintUrl }}</span></div>
          </div>
          <p class="note amber" id="c-cant" role="alert" :hidden="affordability !== 'deposit'">You need sats in your wallet to watch. Deposit with Lightning and you'll come right back here.</p>
          <p class="note amber" id="c-low" :hidden="affordability !== 'topup'">Your balance runs out in a few minutes. Top up now so the stream isn't cut short.</p>
          <p class="small muted" style="line-height: 1.55">Nothing is charged until the video starts. Leave whenever you want: you only pay for the time you watched.</p>
          <div class="row gap-10">
            <button type="button" class="btn btn-ghost" style="flex: 1 1 120px" @click="closeConfirm">Cancel</button>
            <button type="button" class="btn btn-primary" id="c-deposit" style="flex: 2 1 180px" :hidden="affordability !== 'deposit'" @click="depositToJoin">Deposit to join</button>
            <button type="button" class="btn btn-teal" id="c-join" style="flex: 2 1 180px" :hidden="affordability === 'deposit'" @click="acceptJoin">Join stream</button>
          </div>
          <button type="button" class="btn-link text-orange" id="c-topup" style="align-self: center; color: var(--orange); font-weight: 600" :hidden="affordability !== 'topup'" @click="goToTopup">Top up first</button>
        </div>

        <!-- Step 2: choose amount -->
        <div class="stack gap-20" id="cstep-deposit" :hidden="h.confirmStep !== 'deposit'">
          <div class="stack gap-6"><span class="eyebrow" style="font-size: 12px">Top up</span><h2 style="font-size: 24px">How long do you want to watch?</h2><p class="small muted">At {{ formatSats(perMinute(terms)) }} <span class="sat">S</span>/min. Unused sats stay in your wallet.</p></div>
          <div class="stack gap-10" role="group" aria-label="Deposit amount" id="q-list">
            <button v-for="m in quickChoices" :key="m" type="button" class="option" :data-q="m" :aria-pressed="h.topQuick === m" @click="setTopQuick(m)"><span class="label">{{ m === 60 ? '1 hour' : `${m} min` }}</span><span class="mono">{{ formatSats(amountForMinutes(m, terms)) }} <span class="sat">S</span></span></button>
            <button type="button" class="option" data-q="custom" :aria-pressed="h.topQuick === 'custom'" @click="setTopQuick('custom')"><span class="label">Custom amount</span><span class="muted small">Any amount</span></button>
          </div>
          <div class="field" id="q-custom" :hidden="h.topQuick !== 'custom'">
            <label for="q-custom-in">Amount in sats</label>
            <div class="row center gap-10" style="flex-wrap: nowrap"><input class="input" id="q-custom-in" type="text" inputmode="numeric" placeholder="2500" v-model="h.topCustom" @input="topCustomInput" /><span class="sat" style="font-size: 20px">S</span></div>
            <span class="tiny" id="q-hint" :class="h.topHintError ? 'text-red' : 'muted'">{{ h.topHint || "We'll show how long it lasts at this rate" }}</span>
          </div>
          <div class="row gap-10">
            <button type="button" class="btn btn-ghost" style="flex: 1 1 120px" @click="openConfirm('confirm')">Back</button>
            <button type="button" class="btn btn-primary" id="q-go" style="flex: 2 1 180px" :disabled="h.topBusy" @click="getTopupInvoice">Get invoice</button>
          </div>
        </div>

        <!-- Step 3: invoice -->
        <div class="stack gap-20" id="cstep-invoice" :hidden="h.confirmStep !== 'invoice'">
          <h2 style="font-size: 22px">Pay <span id="q-amt">{{ formatSats(topAmount()) }}</span> <span class="sat">S</span> with Lightning</h2>
          <div class="qr" style="align-self: center; width: 200px; height: 200px"><canvas ref="topQrCanvas" aria-label="Lightning invoice QR code"></canvas></div>
          <div class="row gap-8" style="flex-wrap: nowrap"><code class="code-line">{{ h.topInvoice }}</code><button type="button" class="btn btn-ghost btn-sm" @click="copy('topInvoice')">{{ h.topInvoiceCopied ? 'Copied!' : 'Copy' }}</button></div>
          <span class="row center gap-8 small muted"><span class="dot pulse text-orange"></span>Waiting for payment… you'll go back to the stream details</span>
          <button type="button" class="btn btn-ghost" @click="goToTopup">Change amount</button>
        </div>
      </template>
    </section>
  </dialog>
</template>
