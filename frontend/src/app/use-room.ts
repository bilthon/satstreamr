import { computed, nextTick, onMounted, onUnmounted, reactive, ref, useTemplateRef, watch } from 'vue';
import type { SignalingClient } from '../signaling-client.js';
import type { PeerConnection } from '../lib/peer-connection.js';
import type { DataChannel } from '../lib/data-channel.js';
import type { ReceiptCallbacks, SessionReceiver, SessionSender, SessionWallet } from '../payments/session-payments.js';
import type { SessionUI } from '../lib/session-ui.js';
import { appendSessionRecord } from '../lib/session-history.js';
import { clearSession } from '../lib/session-storage.js';
import type { HomeWallet } from '../payments/home-wallet.js';
import type { VideoDeliveryState } from '../lib/video-delivery.js';
import type { ConnectionState } from '../lib/connection-recovery.js';
import type { CapturedMedia } from '../lib/media-capture.js';
import { useTutor } from './use-tutor.js';
import { useViewer } from './use-viewer.js';

/** Composition-root dependencies: no SDK objects or bearer proofs enter view state. */
export interface RoomServices {
  deposit: HomeWallet['deposit'];
  takeInitialMedia?(): CapturedMedia | undefined;
  createClient(): SignalingClient;
  createPeer(): PeerConnection;
  createChannel(channel: RTCDataChannel): DataChannel;
  wallet: SessionWallet;
  sender: SessionSender;
  createReceiver(callbacks: ReceiptCallbacks): SessionReceiver;
  validateMint(url: string): void;
  mintUrl: string;
  isDev: boolean;
  navigate(url: string): void;
}

type MintRecovery = { kind: 'idle' } | { kind: 'grace'; remaining: number } | { kind: 'paused' };

type MediaRecovery = { kind: 'idle' | 'required' | 'requesting' } | { kind: 'failed'; message: string };

function createState(search: string) {
  const params = new URLSearchParams(search);
  return reactive({
    role: params.has('session') ? 'viewer' as const : 'tutor' as const,
    sessionId: params.get('session'),
    status: 'connecting...',
    error: '',
    dcStatus: '—',
    connection: ref<ConnectionState>({ kind: 'connected' }),
    mediaSource: 'camera' as 'camera' | 'screen',
    mediaRecovery: ref<MediaRecovery>({ kind: 'idle' }),
    videoDelivery: ref<VideoDeliveryState>('waiting'),
    sessionDisplay: params.has('session') ? `Session: ${params.get('session')}` : '',
    rateVisible: !params.has('session'),
    rateSats: '2',
    rateInterval: '10',
    freeSeconds: '0',
    receiptFee: 0,
    feeUnavailable: false,
    feeInfoOpen: false,
    startDisabled: false,
    inviteVisible: false,
    inviteId: '',
    inviteUrl: '',
    inviteCopied: false,
    statsVisible: false,
    elapsed: '00:00',
    satsReceived: 0,
    paymentFloat: null as number | null,
    paymentAnimation: 0,
    budget: null as number | null,
    duration: '—',
    chunkPulse: false,
    chunkAnimation: 0,
    freePreview: null as { endsAt: number; totalSecs: number } | null,
    freeRemaining: 0,
    exitVisible: false,
    paused: false,
    mintRecovery: ref<MintRecovery>({ kind: 'idle' }),
    lowFunds: 'normal' as 'normal' | 'warning' | 'countdown',
    countdown: null as number | null,
    fundingRemaining: null as number | null,
    goLive: false,
    goLiveDigit: null as number | null,
    goLiveLabel: false,
    goLiveFade: false,
    joinVisible: false,
    joinRate: 2,
    joinInterval: 10,
    joinFreeSeconds: 0,
    joinBalance: 0,
    joinDuration: '—',
    joinMint: '',
    mismatch: false,
    sessionMint: '',
    summaryVisible: false,
    summaryDuration: '—',
    summarySats: null as number | null,
    summaryChunks: null as number | null,
    invoice: '',
    invoiceCountdown: '',
    invoiceUrgent: false,
    cashoutStatus: '',
    cashoutError: false,
    cashoutAmount: null as number | null,
    cashoutDisabled: false,
    cashoutFunds: null as null | {
      balance: number;
      meltFee: number;
      lightning: number;
      estimated: boolean;
      maxInvoice: number;
    },
    toast: false,
  });
}

export interface RoomActions {
  topUp: HomeWallet['deposit'];
  resumeMedia(): void;
  start(): void;
  leave(): void;
  acceptJoin(): void;
  cancelJoin(): void;
  invoiceChanged(): void;
  payInvoice(): Promise<void>;
  finishCeremony(): void;
}

export interface RoomContext {
  state: ReturnType<typeof createState>;
  services: RoomServices;
  ui: SessionUI;
  localVideo(): HTMLVideoElement | null;
  remoteVideo(): HTMLVideoElement | null;
  alive(): boolean;
  later(callback: () => void, ms: number): ReturnType<typeof setTimeout>;
  onDispose(callback: () => void): void;
  focusJoin(): void;
  startTimer(): void;
  elapsedSeconds(): number;
  showStats(initialBudget?: number): void;
  showFreePreview(endsAt: number, totalSecs: number): void;
  showSummary(sats: number, chunks: number): void;
  setMintDeadline(deadline: number | null, onExpired?: () => void): void;
  getRate(): { rateSatsPerInterval: number; intervalSeconds: number; freeSeconds: number };
}

export function formatElapsed(seconds: number): string {
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}

export function useRoom(services: RoomServices, search: string) {
  const state = createState(search);
  const localVideo = useTemplateRef<HTMLVideoElement>('localVideo');
  const remoteVideo = useTemplateRef<HTMLVideoElement>('remoteVideo');
  const joinAccept = useTemplateRef<HTMLButtonElement>('joinAccept');
  const retryButton = useTemplateRef<HTMLButtonElement>('retryConnectionButton');
  const leaveFailedButton = useTemplateRef<HTMLButtonElement>('leaveFailedConnectionButton');
  let alive = true;
  let sessionStart: number | null = null;
  const cleanups: (() => void)[] = [];
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let previewTimer: ReturnType<typeof setInterval> | undefined;
  let mintTimer: ReturnType<typeof setTimeout> | undefined;
  cleanups.push(() => clearTimeout(mintTimer));
  let actions: RoomActions | undefined;

  const ui: SessionUI = {
    setStatus(text) {
      if (alive) state.status = text;
    },
    showError(text) {
      console.error(`[${state.role}]`, text);
      if (alive) state.error = text;
    },
    setDcStatus(text) {
      if (alive) state.dcStatus = text;
    },
  };

  const context: RoomContext = {
    state,
    services,
    ui,
    localVideo: () => localVideo.value,
    remoteVideo: () => remoteVideo.value,
    alive: () => alive,
    later(callback, ms) {
      const timer = setTimeout(() => {
        timers.delete(timer);
        if (alive) callback();
      }, ms);
      timers.add(timer);
      return timer;
    },
    onDispose(callback) {
      cleanups.push(callback);
    },
    focusJoin() {
      // Vue must reveal the dialog before its Accept button can receive focus.
      void nextTick().then(() => {
        if (alive && state.joinVisible) joinAccept.value?.focus();
      });
    },
    startTimer() {
      sessionStart = Date.now();
    },
    elapsedSeconds() {
      return sessionStart === null ? 0 : Math.floor((Date.now() - sessionStart) / 1000);
    },
    showStats(initialBudget) {
      if (initialBudget !== undefined && sessionStart === null) sessionStart = Date.now();
      state.statsVisible = true;
    },
    showFreePreview(endsAt, totalSecs) {
      stopFreePreview();
      if (!alive || totalSecs <= 0 || endsAt <= Date.now()) return;
      const tick = (): void => {
        state.freeRemaining = Math.max(0, Math.ceil((endsAt - Date.now()) / 1000));
        if (state.freeRemaining === 0) stopFreePreview();
      };
      state.freePreview = { endsAt, totalSecs };
      tick();
      previewTimer = setInterval(tick, 1000);
    },
    setMintDeadline(deadline, onExpired) {
      clearTimeout(mintTimer);
      if (deadline === null) { state.mintRecovery = { kind: 'idle' }; return; }
      const tick = (): void => {
        if (!alive || state.summaryVisible) return;
        const remaining = Math.max(0, deadline - Date.now());
        state.mintRecovery = remaining > 0 ? { kind: 'grace', remaining: Math.ceil(remaining / 1000) } : { kind: 'paused' };
        if (remaining === 0) onExpired?.();
        else mintTimer = setTimeout(tick, Math.min(1000, remaining));
      };
      tick();
    },
    showSummary(sats, chunks) {
      if (!alive || state.summaryVisible) return;
      context.setMintDeadline(null);
      const elapsed = context.elapsedSeconds();
      // Exactly one history record per summary, with the existing key/schema.
      if (state.sessionId !== null) {
        appendSessionRecord({
          sessionId: state.sessionId,
          role: state.role,
          startedAt: new Date(Date.now() - elapsed * 1000).toISOString(),
          durationSeconds: elapsed,
          totalSats: sats,
          totalChunks: chunks,
        });
      }
      state.summaryDuration = formatElapsed(elapsed);
      state.summarySats = sats;
      state.summaryChunks = chunks;
      state.summaryVisible = true;
    },
    getRate() {
      return {
        rateSatsPerInterval: Math.max(1, parseInt(String(state.rateSats), 10) || 2),
        intervalSeconds: Math.max(5, parseInt(String(state.rateInterval), 10) || 10),
        freeSeconds: Math.max(0, parseInt(String(state.freeSeconds), 10) || 0),
      };
    },
  };

  function stopFreePreview(): void {
    clearInterval(previewTimer);
    previewTimer = undefined;
    state.freePreview = null;
    state.freeRemaining = 0;
  }

  const effectiveRate = computed(() => {
    const rate = context.getRate();
    return (rate.rateSatsPerInterval / rate.intervalSeconds * 60).toFixed(1);
  });
  const feePercent = computed(() => (state.receiptFee / context.getRate().rateSatsPerInterval * 100).toFixed(0));
  const feeWarning = computed(() => state.receiptFee / context.getRate().rateSatsPerInterval > 0.3);
  const joinPerMinute = computed(() => {
    if (state.joinInterval <= 0) return '';
    const rate = state.joinRate * 60 / state.joinInterval;
    return Number.isInteger(rate) ? String(rate) : rate.toFixed(1);
  });

  async function copyInvite(): Promise<void> {
    try {
      await navigator.clipboard.writeText(state.inviteUrl);
      if (!alive) return;
      state.inviteCopied = true;
      context.later(() => { state.inviteCopied = false; }, 1800);
    } catch (error) {
      console.error('[invite] clipboard write failed', error);
    }
  }

  watch(() => state.connection.kind, async kind => {
    if (kind !== 'failed') return;
    state.exitVisible = false;
    state.rateVisible = false;
    await nextTick();
    if (alive && state.connection.kind === 'failed') {
      (state.connection.retryable ? retryButton.value : leaveFailedButton.value)?.focus();
    }
  });

  function closeSummary(): void {
    clearSession();
    services.navigate('/app');
  }

  onMounted(() => {
    // Media refs exist before either role opens signaling or handles peer events.
    actions = state.role === 'tutor' ? useTutor(context) : useViewer(context);
  });

  onUnmounted(() => {
    alive = false;
    for (const cleanup of cleanups) cleanup();
    for (const timer of timers) clearTimeout(timer);
    clearInterval(previewTimer);
    // Disposal stops scheduling/media, never rolls back submitted financial work.
  });

  return {
    state,
    effectiveRate,
    feePercent,
    feeWarning,
    joinPerMinute,
    copyInvite,
    closeSummary,
    retryConnection() {
      if (state.connection.kind !== 'failed' || !state.connection.retryable) return;
      services.navigate(state.role === 'tutor' ? '/app/session' : `/app/session?session=${encodeURIComponent(state.sessionId ?? '')}`);
    },
    leaveFailedConnection() {
      if (state.connection.kind !== 'failed') return;
      clearSession();
      services.navigate('/app');
    },
    topUp: (...args: Parameters<HomeWallet['deposit']>) => actions?.topUp(...args) ?? Promise.resolve('cancelled' as const),
    resumeMedia: () => actions?.resumeMedia(),
    start: () => actions?.start(),
    leave: () => actions?.leave(),
    acceptJoin: () => actions?.acceptJoin(),
    cancelJoin: () => actions?.cancelJoin(),
    invoiceChanged: () => actions?.invoiceChanged(),
    payInvoice: () => actions?.payInvoice(),
    finishCeremony: () => actions?.finishCeremony(),
  };
}
