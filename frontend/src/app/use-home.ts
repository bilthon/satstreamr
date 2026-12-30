import { computed, nextTick, onMounted, onUnmounted, reactive, useTemplateRef } from 'vue';
import QRCode from 'qrcode';
import type { HomeWallet, WalletStatus, WithdrawalEstimate } from '../payments/home-wallet.js';
import { parseInvite, type InvitePayload } from '../lib/session-invite.js';
import { clearSession } from '../lib/session-storage.js';
import { loadSessionHistory } from '../lib/session-history.js';
import { amountForMinutes, joinAffordability, perMinute, type StreamTerms } from '../lib/stream-terms.js';

const HISTORY_PAGE = 5;

function inviteToTerms(invite: InvitePayload): StreamTerms {
  return {
    rateSats: invite.rateSatsPerInterval,
    intervalSeconds: invite.intervalSeconds as StreamTerms['intervalSeconds'],
    freePreviewSeconds: (invite.freeSeconds ?? 0) as StreamTerms['freePreviewSeconds'],
  };
}

/** View state only: monetary operations and proof ownership stay behind HomeWallet. */
export function useHome(wallet: HomeWallet, navigate: (url: string) => void, search: string, mintUrl: string) {
  const joinParam = new URLSearchParams(search).get('join');
  const initialInvite = joinParam === null ? null : parseInvite(joinParam);

  const state = reactive({
    wallet: wallet.snapshot(),
    checkingWithdrawal: false,
    withdrawalNotice: '',
    depositRecovery: 'idle' as 'idle' | 'checking' | 'pending',
    preparationRecovery: 'idle' as 'idle' | 'checking' | 'pending',
    mintUrl,
    detailsOpen: false,

    // Session join
    sessionId: '',
    joinError: '',
    activeInvite: initialInvite as InvitePayload | null,
    joinDecodeFailed: joinParam !== null && initialInvite === null,
    history: loadSessionHistory(),
    shown: HISTORY_PAGE,

    // Wallet modal
    walletOpen: false,
    walletPanel: null as 'deposit' | 'withdraw' | null,

    // Join confirmation modal
    confirmOpen: false,
    confirmStep: 'confirm' as 'confirm' | 'deposit' | 'invoice',
    topQuick: 30 as 10 | 30 | 60 | 'custom',
    topCustom: '' as string,
    topHint: '',
    topHintError: false,
    topInvoice: '',
    topBusy: false,
    topInvoiceCopied: false,

    // Deposit (wallet modal)
    amount: '' as string | number,
    depositBusy: false,
    invoice: '',
    depositMessage: '',
    depositVariant: '',
    depositedAmount: 0,
    celebrating: false,
    countdown: 0,
    invoiceCopied: false,
    confetti: false,

    // Withdraw (wallet modal)
    withdrawInvoice: '',
    withdrawBusy: false,
    withdrawStatus: null as WalletStatus | null,
    withdrawRejected: null as { invoice: string; balance: number } | null,
    estimate: null as WithdrawalEstimate | null,
    amountCopied: false,
  });

  const terms = computed<StreamTerms | null>(() => (state.activeInvite ? inviteToTerms(state.activeInvite) : null));
  const affordability = computed(() => (terms.value ? joinAffordability(state.wallet.balance, terms.value) : 'join'));
  const visibleHistory = computed(() => state.history.slice(0, state.shown));

  // Vue binds these keys to HomeApp's template during setup. DOM handles stay
  // private here; the component only needs state and actions for rendering.
  const depositAmountInput = useTemplateRef<HTMLInputElement>('depositAmountInput');
  const withdrawInvoiceInput = useTemplateRef<HTMLTextAreaElement>('withdrawInvoiceInput');
  const sessionInput = useTemplateRef<HTMLInputElement>('sessionInput');
  const qrCanvas = useTemplateRef<HTMLCanvasElement>('qrCanvas');
  const topQrCanvas = useTemplateRef<HTMLCanvasElement>('topQrCanvas');
  const confettiCanvas = useTemplateRef<HTMLCanvasElement>('confettiCanvas');
  const depositPanel = useTemplateRef<HTMLElement>('depositPanel');

  let alive = true;
  let unsubscribe: (() => void) | undefined;
  let depositController: AbortController | undefined;
  let topController: AbortController | undefined;

  // Each panel generation identifies the view that requested an async result.
  // Closing/reopening invalidates old results without cancelling settlement.
  let estimateGeneration = 0;
  let withdrawalGeneration = 0;

  let celebrationTimer: ReturnType<typeof setTimeout> | undefined;
  let countdownTimer: ReturnType<typeof setInterval> | undefined;
  let animationFrame = 0;
  const copyTimers = new Set<ReturnType<typeof setTimeout>>();

  // ---- Deposit view and observation lifecycle ------------------------------

  function cancelCelebration(): void {
    clearTimeout(celebrationTimer);
    clearInterval(countdownTimer);
    cancelAnimationFrame(animationFrame);

    state.celebrating = false;
    state.confetti = false;
    state.countdown = 0;
  }

  function resetDeposit(): void {
    // Abort detaches this view; wallet polling/minting continues to completion
    // or expiry. Clean UI timers and ignore late results without abandoning funds.
    depositController?.abort();
    depositController = undefined;
    cancelCelebration();

    state.amount = '';
    state.depositBusy = false;
    state.invoice = '';
    state.depositMessage = '';
    state.depositVariant = '';
    state.invoiceCopied = false;
  }

  function depositStatus(message: string, variant: string): void {
    state.depositMessage = message;
    state.depositVariant = variant;
  }

  async function generateInvoice(): Promise<void> {
    if (state.depositBusy) {
      return;
    }

    const raw = String(state.amount).trim();
    const amount = parseInt(raw, 10);
    if (!raw || isNaN(amount) || amount <= 0) {
      depositStatus('Please enter a valid amount.', 'error');
      return;
    }

    cancelCelebration();
    depositController?.abort();
    const controller = new AbortController();
    depositController = controller;
    const current = (): boolean => alive && !controller.signal.aborted;

    state.depositBusy = true;
    state.invoice = '';
    state.depositMessage = '';

    try {
      const result = await wallet.deposit(amount, invoice => {
        if (!current()) {
          return;
        }

        state.invoice = invoice;
        depositStatus('Waiting for payment…', 'waiting');

        // Draw only after Vue has updated the invoice area, and only if this
        // deposit is still being observed when that update completes.
        void nextTick().then(() => {
          if (current() && qrCanvas.value) {
            return QRCode.toCanvas(qrCanvas.value, `lightning:${invoice}`, { width: 200 });
          }
        }).catch((error: unknown) => {
          console.error('[deposit] QR code render failed', error);
        });
      }, controller.signal);

      if (!current()) {
        return;
      }

      if (result === 'paid') {
        state.invoice = '';
        state.amount = '';
        state.depositedAmount = amount;
        state.celebrating = true;
        depositStatus('', 'success');

        state.countdown = 8;
        countdownTimer = setInterval(() => {
          if (state.countdown > 1) {
            state.countdown--;
          }
        }, 1000);
        celebrationTimer = setTimeout(resetDeposit, 8_000);

        if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
          state.confetti = true;

          // The conditional canvas must be mounted before measuring/drawing.
          await nextTick();
          if (current()) {
            launchConfetti();
          }
        }
      } else if (result === 'expired') {
        depositStatus('Invoice expired — please try again.', 'expired');
      }
    } catch (error) {
      if (current()) {
        state.invoice = '';
        depositStatus(error instanceof Error ? error.message : String(error), 'error');
      }
    } finally {
      if (current()) {
        state.depositBusy = false;
      }
    }
  }

  // Canvas drawing is an effect; Vue owns the canvas element and its lifetime.
  function launchConfetti(): void {
    const canvas = confettiCanvas.value;
    const panel = depositPanel.value;
    if (!canvas || !panel) {
      return;
    }

    canvas.width = panel.offsetWidth;
    canvas.height = panel.offsetHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      state.confetti = false;
      return;
    }

    const colors = ['#10d9a0', '#f7931a', '#f0c419', '#7c3aed', '#38bdf8', '#eef2ff'];
    const particles = Array.from({ length: 40 }, () => ({
      x: canvas.width / 2 + (Math.random() - 0.5) * 60,
      y: canvas.height * 0.35,
      vx: (Math.random() - 0.5) * 8,
      vy: -(Math.random() * 6 + 2),
      w: Math.random() * 6 + 3,
      h: Math.random() * 4 + 2,
      color: colors[Math.floor(Math.random() * colors.length)] ?? '#10d9a0',
      rotation: Math.random() * Math.PI * 2,
      rotationSpeed: (Math.random() - 0.5) * 0.3,
    }));
    const start = performance.now();

    function frame(now: number): void {
      if (!alive || !state.confetti || !ctx || !canvas) {
        return;
      }

      const elapsed = now - start;
      ctx.clearRect(0, 0, canvas.width, canvas.height);

      for (const p of particles) {
        p.vy += 0.12;
        p.vx *= 0.98;
        p.vy *= 0.98;
        p.x += p.vx;
        p.y += p.vy;
        p.rotation += p.rotationSpeed;

        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rotation);
        ctx.globalAlpha = elapsed > 1700 ? Math.max(0, 1 - (elapsed - 1700) / 800) : 1;
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
        ctx.restore();
      }

      if (elapsed < 2500) {
        animationFrame = requestAnimationFrame(frame);
      } else {
        state.confetti = false;
      }
    }

    animationFrame = requestAnimationFrame(frame);
  }

  // Clipboard feedback is shared by the funding and withdrawal panels.
  async function copy(kind: 'invoice' | 'amount' | 'topInvoice'): Promise<void> {
    const value = kind === 'invoice' ? state.invoice
      : kind === 'topInvoice' ? state.topInvoice
      : String(state.estimate?.maxAmount ?? '');
    if (!value) {
      return;
    }

    try {
      await navigator.clipboard.writeText(value);
      if (!alive) {
        return;
      }

      if (kind === 'invoice') state.invoiceCopied = true;
      else if (kind === 'topInvoice') state.topInvoiceCopied = true;
      else state.amountCopied = true;

      const timer = setTimeout(() => {
        copyTimers.delete(timer);
        if (kind === 'invoice') state.invoiceCopied = false;
        else if (kind === 'topInvoice') state.topInvoiceCopied = false;
        else state.amountCopied = false;
      }, 1800);
      copyTimers.add(timer);
    } catch (error) {
      console.error('[wallet] clipboard write failed', error);
    }
  }

  // ---- Wallet modal --------------------------------------------------------

  async function openWallet(panel: 'deposit' | 'withdraw' | null = null): Promise<void> {
    state.walletOpen = true;
    if (panel === 'deposit') await setWalletPanel('deposit');
    else if (panel === 'withdraw') await setWalletPanel('withdraw');
  }

  function closeWallet(): void {
    state.walletOpen = false;
    state.walletPanel = null;
    resetDeposit();
    closeWithdraw();
  }

  async function setWalletPanel(panel: 'deposit' | 'withdraw'): Promise<void> {
    if (state.walletPanel === panel) {
      state.walletPanel = null;
      if (panel === 'deposit') resetDeposit();
      else closeWithdraw();
      return;
    }
    // Tear down the panel we are leaving so its wallet observer is detached.
    if (state.walletPanel === 'deposit') resetDeposit();
    else if (state.walletPanel === 'withdraw') closeWithdraw();

    state.walletPanel = panel;
    if (panel === 'deposit') {
      resetDeposit();
      await nextTick();
      if (alive) depositAmountInput.value?.focus();
    } else {
      await openWithdraw();
    }
  }

  async function resetAndFocus(): Promise<void> {
    resetDeposit();
    await nextTick();
    if (alive) depositAmountInput.value?.focus();
  }

  // ---- Withdrawal view: hide stale results, let the wallet settle ----------

  async function openWithdraw(): Promise<void> {
    state.withdrawInvoice = '';
    state.withdrawStatus = null;
    state.withdrawRejected = null;
    state.estimate = null;
    state.amountCopied = false;

    const generation = ++estimateGeneration;

    await nextTick();
    if (!alive) {
      return;
    }
    withdrawInvoiceInput.value?.focus();

    try {
      const estimate = await wallet.estimateWithdrawal();
      if (alive && generation === estimateGeneration) {
        state.estimate = estimate;
      }
    } catch (error) {
      console.warn('[withdraw] could not estimate max withdrawable:', error);
    }
  }

  function closeWithdraw(): void {
    estimateGeneration++;
    withdrawalGeneration++;

    state.withdrawInvoice = '';
    state.withdrawStatus = null;
    state.withdrawRejected = null;
    state.estimate = null;
  }

  // Retrying the same invoice helps only after the balance grows.
  const withdrawBlocked = computed(() => state.withdrawRejected !== null
    && state.withdrawInvoice.trim() === state.withdrawRejected.invoice
    && state.wallet.balance <= state.withdrawRejected.balance);

  // An error describes the invoice that was tried, not the next one.
  function withdrawInvoiceInputChanged(): void {
    if (!state.withdrawBusy) state.withdrawStatus = null;
    state.withdrawRejected = null;
  }

  async function payInvoice(): Promise<void> {
    if (state.withdrawBusy || withdrawBlocked.value) {
      return;
    }

    const invoice = state.withdrawInvoice.trim();
    if (!invoice) {
      state.withdrawStatus = {
        message: 'Please paste a Lightning invoice.',
        variant: 'error',
      };
      return;
    }

    const lower = invoice.toLowerCase();
    if (!lower.startsWith('lnbc') && !lower.startsWith('lntb')) {
      state.withdrawStatus = {
        message: 'Unrecognised invoice prefix — expected lnbc… (mainnet) or lntb… (testnet). Continuing anyway, but payment may fail.',
        variant: 'warning',
      };
    }

    const generation = ++withdrawalGeneration;
    const current = (): boolean => alive && generation === withdrawalGeneration;
    state.withdrawalNotice = '';
    state.withdrawBusy = true;

    try {
      const result = await wallet.withdraw(invoice, progress => {
        if (current()) {
          state.withdrawStatus = progress;
        }
      });

      if (current()) {
        state.withdrawStatus = result;
        if (result.balanceTooLow) state.withdrawRejected = { invoice, balance: state.wallet.balance };
        if (result.variant === 'success') {
          state.withdrawInvoice = '';
        }
      }
    } catch (error) {
      if (current()) {
        state.withdrawStatus = {
          message: error instanceof Error ? error.message : String(error),
          variant: 'error',
        };
      }
    } finally {
      // Keep the submit guard until settlement ends, even if the panel closed.
      if (alive) {
        state.withdrawBusy = false;
      }
    }
  }

  // ---- Join confirmation + top-up ------------------------------------------

  function openConfirm(step: 'confirm' | 'deposit' | 'invoice' = 'confirm'): void {
    state.confirmStep = step;
    state.confirmOpen = true;
  }

  function closeConfirm(): void {
    state.confirmOpen = false;
    resetTopup();
  }

  function resetTopup(): void {
    topController?.abort();
    topController = undefined;
    state.topInvoice = '';
    state.topBusy = false;
    state.topHint = '';
    state.topHintError = false;
    state.topInvoiceCopied = false;
    state.confirmStep = 'confirm';
  }

  function topAmount(): number {
    if (state.topQuick === 'custom') return parseInt(state.topCustom, 10) || 0;
    return terms.value ? amountForMinutes(state.topQuick, terms.value) : 0;
  }

  function setTopQuick(choice: 10 | 30 | 60 | 'custom'): void {
    state.topQuick = choice;
    state.topHint = '';
    state.topHintError = false;
  }

  function topCustomInput(): void {
    const t = terms.value;
    const n = parseInt(state.topCustom, 10) || 0;
    state.topHintError = false;
    state.topHint = t && n >= t.rateSats
      ? `About ${Math.floor(n / perMinute(t))} min of watching at this rate`
      : '';
  }

  function goToTopup(): void {
    state.confirmStep = 'deposit';
  }

  async function getTopupInvoice(): Promise<void> {
    if (state.topBusy) return;
    const t = terms.value;
    if (!t) return;
    const amount = topAmount();
    if (amount < t.rateSats) {
      state.topHintError = true;
      state.topHint = `Enter at least ${t.rateSats} sats, enough for one payment.`;
      return;
    }

    topController?.abort();
    const controller = new AbortController();
    topController = controller;
    const current = (): boolean => alive && !controller.signal.aborted;

    state.topBusy = true;
    state.topInvoice = '';
    state.confirmStep = 'invoice';

    try {
      const result = await wallet.deposit(amount, invoice => {
        if (!current()) return;
        state.topInvoice = invoice;
        void nextTick().then(() => {
          if (current() && topQrCanvas.value) {
            return QRCode.toCanvas(topQrCanvas.value, `lightning:${invoice}`, { width: 160 });
          }
        }).catch((error: unknown) => {
          console.error('[topup] QR code render failed', error);
        });
      }, controller.signal);

      if (!current()) return;
      if (result === 'paid') {
        // Balance updates through the wallet subscription; return to the terms.
        resetTopup();
      } else if (result === 'expired') {
        state.topHintError = true;
        state.topHint = 'Invoice expired — please try again.';
        state.confirmStep = 'deposit';
      }
    } catch (error) {
      if (current()) {
        state.topHintError = true;
        state.topHint = error instanceof Error ? error.message : String(error);
        state.confirmStep = 'deposit';
      }
    } finally {
      if (current()) state.topBusy = false;
    }
  }

  // ---- Session navigation and history display ------------------------------

  function startStreaming(): void {
    clearSession();
    navigate('/app/live');
  }

  function navigateToViewer(sessionId: string): void {
    clearSession();
    navigate(`/app/session?session=${encodeURIComponent(sessionId)}`);
  }

  function join(): void {
    const raw = state.sessionId.trim();
    if (!raw) {
      state.joinError = 'Please enter an invite link or session ID.';
      return;
    }
    state.joinError = '';

    const match = raw.match(/join=([^&]+)/);
    const code = decodeURIComponent(match ? match[1]! : raw);
    const invite = parseInvite(code);
    if (invite) {
      state.activeInvite = invite;
      state.joinDecodeFailed = false;
      openConfirm();
      return;
    }
    if (/^[A-Za-z0-9_-]{6,}$/.test(raw)) {
      navigateToViewer(raw);
      return;
    }
    state.joinError = "That doesn't look like an invite link or session ID. Ask the streamer to send the link again.";
  }

  // Accept the terms: carry the invite (and prior consent) into the session so
  // the session page does not prompt a second time, then open the session.
  function acceptJoin(): void {
    const invite = state.activeInvite;
    if (!invite) return;
    sessionStorage.setItem('pending_join', JSON.stringify({ ...invite, consented: true }));
    navigateToViewer(invite.sessionId);
  }

  function depositToJoin(): void {
    goToTopup();
  }

  function showMoreHistory(): void {
    state.shown += HISTORY_PAGE;
  }

  function formatDate(iso: string): string {
    try {
      return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    } catch {
      return iso;
    }
  }

  function formatDuration(seconds: number): string {
    if (seconds >= 3600) {
      const minutes = Math.round((seconds % 3600) / 60);
      return `1 h ${String(minutes).padStart(2, '0')} min`;
    }
    return `${Math.round(seconds / 60)} min`;
  }

  // This composable owns subscriptions and scheduled effects. Vue owns the DOM
  // refs; teardown also invalidates work awaiting wallet results.
  onMounted(() => {
    unsubscribe = wallet.subscribe(snapshot => {
      state.wallet = snapshot;
    });
    state.wallet = wallet.snapshot();
    if (state.wallet.pendingDeposits) void retryDeposits();
    if (state.wallet.pendingWithdrawal) void checkWithdrawal();

    // An invite link lands straight on the terms; a bad one shows the error.
    if (state.activeInvite) {
      state.sessionId = `${window.location.origin}/app?join=${joinParam}`;
      openConfirm();
    } else if (state.joinDecodeFailed) {
      state.joinError = "That doesn't look like an invite link or session ID. Ask the streamer to send the link again.";
    } else if (window.location.hash === '#join') {
      sessionInput.value?.focus();
    }
  });

  onUnmounted(() => {
    alive = false;
    unsubscribe?.();
    resetDeposit();
    resetTopup();
    estimateGeneration++;
    withdrawalGeneration++;
    for (const timer of copyTimers) {
      clearTimeout(timer);
    }
  });

  async function checkWithdrawal(): Promise<void> {
    if (state.checkingWithdrawal || state.withdrawBusy) return;
    state.checkingWithdrawal = true;
    try {
      const result = await wallet.recoverWithdrawal();
      state.withdrawalNotice = result.paid ? `Payment sent. ${result.changeSats} sats change returned.` : 'Invoice unpaid. Reserved funds returned.';
    } catch {
      state.withdrawalNotice = 'Still pending. Check again later.';
    } finally { state.checkingWithdrawal = false; }
  }

  async function retryDeposits(): Promise<void> {
    if (state.depositRecovery === 'checking') return;
    state.depositRecovery = 'checking';
    try {
      await wallet.recoverDeposits();
      if (alive) state.depositRecovery = state.wallet.pendingDeposits ? 'pending' : 'idle';
    } catch {
      if (alive) state.depositRecovery = 'pending';
    }
  }

  async function retryPreparation(): Promise<void> {
    if (state.preparationRecovery === 'checking') return;
    state.preparationRecovery = 'checking';
    try {
      await wallet.recoverPreparation();
      if (alive) state.preparationRecovery = 'idle';
    } catch {
      if (alive) state.preparationRecovery = 'pending';
    }
  }

  return {
    state,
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
  };
}
