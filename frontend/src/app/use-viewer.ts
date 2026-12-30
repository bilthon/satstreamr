import type { DataChannel } from '../lib/data-channel.js';
import type { NegotiationDescription } from '../types/signaling.js';
import type { ViewerStatusMessage } from '../types/data-channel.js';
import type { SendingSession } from '../payments/session-payments.js';
import { InsufficientFundsError } from '../payments/ports.js';
import { ConnectionRecovery } from '../lib/connection-recovery.js';
import { MintMismatchError } from '../lib/mint-guard.js';
import { saveSession, loadSession, updateSession, clearSession } from '../lib/session-storage.js';
import { observeVideoDelivery } from '../lib/video-delivery.js';
import { wireSharedPeerHandlers } from '../lib/peer-setup.js';
import type { RoomActions, RoomContext } from './use-room.js';

/** Viewer consent, transport and scheduler orchestration; wallet work stays behind SessionSender. */
export function useViewer(room: RoomContext): RoomActions {
  const { state, services, ui } = room;
  const payments = services.sender;
  const sessionId = state.sessionId;
  let rate = 2;
  let interval = 10;
  let freeSeconds = 0;
  let invitedRate: number | null = null;
  let invitedInterval: number | null = null;
  let invitedMint: string | null = null;
  let invitedConsent = false;
  let confirmationShown = false;
  let assignedPeerId = '';
  let assignedRejoinToken = '';
  let localStream: MediaStream | null = null;
  let dataChannel: DataChannel | null = null;
  let scheduler: SendingSession | null = null;
  let videoDelivery: ReturnType<typeof observeVideoDelivery> | undefined;
  let signalingConnected = false;
  let walletReady = false;
  let preparing: Promise<number> | undefined;
  let fundingTimer: ReturnType<typeof setInterval> | undefined;
  let fundingDeadline: number | undefined;
  let totalSats = 0;
  let totalChunks = 0;
  let latestMintChunk = -1;
  let ended = false;
  let countdownTimer: ReturnType<typeof setInterval> | undefined;
  let unsubscribeBalance: (() => void) | undefined;
  let resolveDecision: ((accepted: boolean) => void) | undefined;
  const decision = new Promise<boolean>(resolve => { resolveDecision = resolve; });
  const active = (): boolean => room.alive() && !ended && state.connection.kind !== 'failed';
  const recovery = new ConnectionRecovery(value => { state.connection = value; }, () => {
    ui.setStatus('connection lost');
    ui.setDcStatus('closed');
    clearFundingWait();
    stopCountdown();
    room.setMintDeadline(null);
    releaseChannel();
    stopMedia();
    client.disconnect();
  });

  try {
    const raw = sessionStorage.getItem('pending_join');
    if (raw !== null) {
      const pending = JSON.parse(raw) as Record<string, unknown>;
      if (typeof pending['rateSatsPerInterval'] === 'number') rate = invitedRate = pending['rateSatsPerInterval'];
      if (typeof pending['intervalSeconds'] === 'number') interval = invitedInterval = pending['intervalSeconds'];
      if (typeof pending['freeSeconds'] === 'number' && pending['freeSeconds'] >= 0) freeSeconds = Math.floor(pending['freeSeconds']);
      if (typeof pending['mintUrl'] === 'string') invitedMint = pending['mintUrl'];
      if (pending['consented'] === true) invitedConsent = true;
    }
  } catch {
    // Unavailable or malformed invite storage remains non-fatal.
  }

  function showConfirm(dialogRate: number, dialogInterval: number, mint: string | null): void {
    state.joinRate = dialogRate;
    state.joinInterval = dialogInterval;
    state.joinFreeSeconds = freeSeconds > 0 ? Math.floor(freeSeconds) : 0;
    state.joinMint = mint ?? services.mintUrl;
    const balance = payments.getBalance();
    state.joinBalance = balance;
    if (dialogRate > 0 && dialogInterval > 0 && balance > 0) {
      const seconds = Math.floor(balance / dialogRate) * dialogInterval + state.joinFreeSeconds;
      if (seconds >= 60) {
        const minutes = Math.floor(seconds / 60);
        state.joinDuration = seconds % 60 > 0 ? `~${minutes} min ${seconds % 60}s` : `~${minutes} min`;
      } else {
        state.joinDuration = `~${seconds}s`;
      }
    } else {
      state.joinDuration = balance === 0 ? '0 — deposit first' : '—';
    }
    // A viewer who accepted the terms on /app never sees a second prompt; the
    // dialog fields are still populated in case other code reads them.
    if (confirmationShown || invitedConsent) return;
    confirmationShown = true;
    state.joinVisible = true;
    room.focusJoin();
  }

  function decide(accepted: boolean): void {
    state.joinVisible = false;
    resolveDecision?.(accepted);
    resolveDecision = undefined;
  }

  // Preserve invite-before-socket consent presentation. No media or wallet
  // preparation happens until the same decision promise resolves to true.
  // A viewer who already accepted the terms on /app carries consent forward,
  // so the session page honours it instead of prompting a second time.
  if (invitedRate !== null && invitedInterval !== null) {
    if (invitedConsent) decide(true);
    else showConfirm(invitedRate, invitedInterval, invitedMint);
  }
  let peer = services.createPeer();
  let tutorOfferArrived = false;
  // Bumped on every offer; a handler whose offer was superseded stops before negotiating or answering.
  let offerGeneration = 0;
  let iceServers: RTCIceServer[] | undefined;
  const client = services.createClient();

  function notifyStatus(message: ViewerStatusMessage): void {
    if (!active() || !dataChannel?.isOpen) return;
    dataChannel.sendMessage(message);
  }

  function clearFundingWait(): void {
    clearInterval(fundingTimer);
    fundingTimer = undefined;
    fundingDeadline = undefined;
    state.fundingRemaining = null;
  }

  function waitForFunds(): void {
    if (fundingTimer !== undefined && fundingDeadline !== undefined) {
      notifyStatus({ type: 'viewer_status', status: 'outOfSats', deadline: fundingDeadline });
      return;
    }
    walletReady = false;
    const savedDeadline = loadSession()?.fundingEndsAt;
    const deadline = typeof savedDeadline === 'number' && Number.isFinite(savedDeadline)
      ? Math.min(savedDeadline, Date.now() + 60_000) : Date.now() + 60_000;
    fundingDeadline = deadline;
    updateSession({ fundingEndsAt: deadline });
    const tick = (): void => {
      state.fundingRemaining = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      if (state.fundingRemaining === 0) {
        if (sessionId !== null) client.send({ type: 'end_session', sessionId });
        endSession();
        client.disconnect();
      }
    };
    fundingTimer = setInterval(tick, 1000);
    notifyStatus({ type: 'viewer_status', status: 'outOfSats', deadline });
    tick();
  }

  async function preparePayments(): Promise<number> {
    if (preparing) return preparing;
    walletReady = false;
    refillStalled = false;
    preparing = payments.prepare(rate, interval);
    try {
      const chunks = await preparing;
      if (active()) {
        walletReady = true;
        if (loadSession()?.fundingEndsAt !== undefined) {
          clearFundingWait();
          updateSession({ fundingEndsAt: undefined });
          notifyStatus({ type: 'viewer_status', status: 'live' });
          scheduler?.start();
        }
      }
      return chunks;
    } finally {
      preparing = undefined;
      if (active()) updateBudget(payments.getBalance());
    }
  }

  // A refill that cannot add payments is not repeated until the last prepared one is used.
  let refillStalled = false;

  function refillPayments(): void {
    if (!active() || preparing || !walletReady || !payments.needsRefill(rate, interval)) return;
    const before = payments.preparedPayments(rate);
    if (refillStalled && before > 0) return;
    const attempt = payments.prepare(rate, interval);
    preparing = attempt;
    void attempt.then(ready => { refillStalled = ready <= before; }, error => {
      if (!active()) return;
      if (error instanceof InsufficientFundsError) {
        refillStalled = true;
        if (payments.preparedPayments(rate) > 0) return;
        scheduler?.stop();
        waitForFunds();
      } else room.later(refillPayments, 10_000);
    }).finally(() => { if (preparing === attempt) preparing = undefined; });
  }

  function stopCountdown(): void {
    clearInterval(countdownTimer);
    countdownTimer = undefined;
  }

  function enterPhase(phase: 'normal' | 'warning' | 'countdown', seconds = 10): void {
    if (phase === state.lowFunds && phase !== 'countdown') return;
    state.lowFunds = phase;
    state.countdown = null;
    stopCountdown();
    if (phase === 'countdown') {
      state.countdown = seconds;
      countdownTimer = setInterval(() => {
        seconds--;
        if (seconds <= 0) {
          stopCountdown();
          state.countdown = 0;
        } else {
          state.countdown = seconds;
        }
      }, 1000);
    }
  }

  function updateBudget(balance: number): void {
    if (!active()) return;
    state.budget = balance;
    const remaining = rate <= 0 || interval <= 0 ? Infinity : Math.floor(balance / rate) * interval;
    // Warn once less than three minutes of paid time remains; the final
    // ten-second countdown still takes over below.
    if (remaining <= 10) enterPhase('countdown', remaining);
    else if (remaining < 180) enterPhase('warning');
    else enterPhase('normal');
    state.duration = rate <= 0 || interval <= 0 ? '—' : `~${Math.floor(balance / rate * interval / 60)} min at current rate`;
  }

  function releaseChannel(): void {
    unsubscribeBalance?.();
    unsubscribeBalance = undefined;
    scheduler?.stop();
    scheduler = null;
  }

  function stopMedia(): void {
    videoDelivery?.dispose();
    peer.close();
    localStream?.getTracks().forEach(track => track.stop());
  }

  function endSession(): void {
    ended = true;
    recovery.dispose();
    client.disconnect();
    clearFundingWait();
    scheduler?.stop();
    stopCountdown();
    enterPhase('normal');
    releaseChannel();
    stopMedia();
    state.exitVisible = false;
    room.showSummary(totalSats, totalChunks);
  }

  async function startMedia(): Promise<void> {
    try {
      const stream = await peer.initMedia();
      if (!active()) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      localStream = stream;
      const video = room.localVideo();
      if (video) video.srcObject = stream;
    } catch (error) {
      if (active()) ui.showError(error instanceof Error ? error.message : String(error));
    }
  }

  function cancelledJoin(): void {
    ui.setStatus('cancelled');
    scheduler?.stop();
    if (sessionId !== null) client.send({ type: 'end_session', sessionId });
    client.disconnect();
    clearSession();
    try {
      sessionStorage.removeItem('pending_join');
    } catch {
      // Optional invite storage can be unavailable.
    }
    services.navigate('/app');
  }

  function setupPeer(): void {
    const owner = peer;
    wireSharedPeerHandlers(peer, () => sessionId, client, ui.setStatus, room.remoteVideo(), ice => {
        if (ice === 'connected' || ice === 'completed') recovery.restored('peer');
        else if (ice === 'disconnected' || ice === 'failed' || ice === 'closed') {
          if (recovery.lost('peer')) client.reconnect();
        }
      }, () => active() && owner === peer);
    const delivery = observeVideoDelivery(peer.getPeerConnection(), status => {
      if (active() && owner === peer) {
        state.videoDelivery = status;
        if (state.fundingRemaining === null) notifyStatus({ type: 'viewer_status', status: status === 'live' ? 'live' : 'videoFrozen' });
      }
    });
    videoDelivery = delivery;
    peer.onDataChannel = event => {
      const raw = event.channel;
      raw.onopen = () => {
        if (!active() || owner !== peer) return;
        recovery.restored('channel');
        dataChannel = services.createChannel(raw);
        ui.setDcStatus('open');
        const saved = loadSession();
        const initialChunkId = saved?.chunkCount ?? 0;
        const initialTotalSatsPaid = saved?.totalSatsPaid ?? 0;
        let initialDelaySecs = interval;
        if (initialChunkId === 0) {
          if (typeof saved?.freeEndsAt === 'number') {
            const remaining = Math.ceil((saved.freeEndsAt - Date.now()) / 1000);
            initialDelaySecs = remaining > 0 ? remaining : interval;
            if (remaining > 0) room.showFreePreview(saved.freeEndsAt, Math.max(freeSeconds, remaining));
          } else if (freeSeconds > 0) {
            const freeEndsAt = Date.now() + freeSeconds * 1000;
            updateSession({ freeEndsAt });
            initialDelaySecs = freeSeconds;
            room.showFreePreview(freeEndsAt, freeSeconds);
          }
        }
        totalSats = initialTotalSatsPaid;
        totalChunks = initialChunkId;
        room.showStats(payments.getBalance());
        updateBudget(payments.getBalance());
        state.paused = false;
        unsubscribeBalance = payments.onBalanceChange(updateBudget);

        if (sessionId === null) return;
        const channel = dataChannel;
        scheduler = payments.createSession({
          sendMessage: message => channel.sendMessage(message),
          onMessage: handler => channel.onMessage(message => {
            if (active() && owner === peer && message.type === 'mint_status' && message.chunkId >= latestMintChunk) {
              latestMintChunk = message.chunkId;
              room.setMintDeadline(message.deadline);
              if (message.deadline !== null) state.paused = true;
            }
            handler(message);
          }),
        }, {
          sessionId,
          canPay: () => active() && state.connection.kind === 'connected' && walletReady && owner === peer && signalingConnected && raw.readyState === 'open' && delivery.canPay() && payments.preparedPayments(rate) > 0,
          intervalSecs: interval,
          chunkSats: rate,
          initialDelaySecs,
          initialChunkId,
          initialTotalSatsPaid,
          onStateChange: counters => {
            totalSats = counters.totalSatsPaid;
            totalChunks = counters.chunkId;
            updateSession({ chunkCount: counters.chunkId, totalSatsPaid: counters.totalSatsPaid });
          },
        });
        scheduler.onBudgetExhausted(() => {
          if (!active()) return;
          stopCountdown();
          waitForFunds();
        });
        scheduler.onPaymentFailure(reason => {
          if (!active()) return;
          ui.showError(`Payment failed — session paused: ${reason}`);
          state.paused = true;
        });
        scheduler.onChunkPaid((chunkId, totalPaid, balance) => {
          totalSats = totalPaid;
          totalChunks = chunkId + 1;
          if (!active()) return;
          updateBudget(balance);
          state.chunkPulse = true;
          state.chunkAnimation++;
          room.later(() => { state.chunkPulse = false; }, 500);
          if (state.paused) state.error = '';
          state.paused = false;
          room.setMintDeadline(null);
          if (!walletReady && payments.getBalance() >= rate) {
            void preparePayments().catch(() => { if (active()) ui.showError('Payment settled. Wallet preparation needs a retry.'); });
          } else refillPayments();
        });
        if (payments.hasPendingPayment(sessionId)) scheduler.start();
        else if (saved?.fundingEndsAt !== undefined || (walletReady && payments.getBalance() < rate)) waitForFunds();
        else scheduler.start();
      };
      raw.onclose = () => {
        // A replaced peer's channel can close after the new one opened; leave the new one alone.
        if (!active() || owner !== peer) return;
        ui.setDcStatus('closed');
        releaseChannel();
        if (recovery.lost('channel')) client.reconnect();
      };
    };
  }

  // Waiting for media is presentation/session work, unlike a submitted wallet
  // operation. Disposal resolves outstanding waits and stops their timers.
  const mediaWaits = new Set<() => void>();
  async function waitForMedia(): Promise<void> {
    const deadline = Date.now() + 10_000;
    while (active() && localStream === null && Date.now() < deadline) {
      await new Promise<void>(resolve => {
        const finish = (): void => { mediaWaits.delete(finish); resolve(); };
        mediaWaits.add(finish);
        room.later(finish, 100);
      });
    }
  }

  async function handleOffer({ offerId, ...offer }: NegotiationDescription, generation: number): Promise<void> {
    const current = () => active() && generation === offerGeneration;
    if (sessionId === null) {
      ui.showError('Offer received but no sessionId');
      return;
    }
    if (!await decision || !current()) return;
    if (localStream === null) {
      ui.setStatus('offer received -- waiting for local media…');
      await waitForMedia();
    }
    if (!current()) return;
    if (localStream === null) {
      ui.showError('Local media stream unavailable -- cannot answer offer');
      return;
    }
    ui.setStatus('offer received -- creating answer…');
    stopCountdown();
    state.lowFunds = 'normal';
    releaseChannel();
    dataChannel = null;
    try {
      const answer = await peer.handleOffer(offer, localStream);
      if (!current()) return;
      client.send({ type: 'answer', sessionId, sdp: { type: answer.type, sdp: answer.sdp, ...(offerId !== undefined ? { offerId } : {}) } });
      ui.setStatus('answer sent -- waiting for ICE…');
      state.exitVisible = true;
    } catch (error) {
      if (current()) ui.showError(`Failed to handle offer: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  function renewPeer(): void {
    videoDelivery?.dispose();
    recovery.expectPeer();
    const previous = peer;
    peer = services.createPeer();
    previous.close();
    setupPeer();
    if (iceServers) peer.useIceServers(iceServers);
  }

  setupPeer();
  client.onConnect(() => {
    if (!active()) return;
    signalingConnected = true;
    recovery.restored('signaling');
    if (sessionId === null) {
      ui.showError('No session ID found in URL. Add ?session=<id> to the URL.');
      ui.setStatus('error -- no session ID');
      return;
    }
    ui.setStatus(confirmationShown ? 'connected -- awaiting your confirmation…' : 'connected -- loading session info…');
    client.send({ type: 'join_session', sessionId });
    client.setSessionId(sessionId);
    if (payments.getBalance() === 0) {
      state.toast = true;
      room.later(() => { state.toast = false; }, 8000);
    }
    void decision.then(accepted => {
      if (!active()) return;
      if (!accepted) {
        cancelledJoin();
        return;
      }
      const existing = loadSession();
      const same = existing !== null && existing.sessionId === sessionId;
      saveSession({
        sessionId,
        peerId: assignedPeerId,
        rejoinToken: assignedRejoinToken,
        role: 'viewer',
        chunkCount: same ? existing.chunkCount ?? 0 : 0,
        totalSatsPaid: same ? existing.totalSatsPaid ?? 0 : 0,
        ...(same && typeof existing.freeEndsAt === 'number' ? { freeEndsAt: existing.freeEndsAt } : {}),
        ...(same && typeof existing.fundingEndsAt === 'number' ? { fundingEndsAt: existing.fundingEndsAt } : {}),
      });
      ui.setStatus('joining session…');
      void startMedia();
    });
  });
  client.onDisconnecting(() => {
    if (!active()) return;
    signalingConnected = false;
    recovery.lost('signaling');
    ui.setStatus('reconnecting…');
  });
  client.onDisconnect(() => {
    signalingConnected = false;
    ui.setStatus('disconnected');
  });
  client.onReconnected(() => {
    if (!active()) return;
    signalingConnected = true;
    recovery.restored('signaling');
    const saved = loadSession();
    ui.setStatus(saved ? `reconnected -- session ${saved.sessionId}` : 'reconnected');
    if (saved) state.sessionDisplay = `Session: ${saved.sessionId}`;
  });
  client.onMessage(message => {
    if (!active()) return;
    switch (message.type) {
      case 'session_created':
        // The slot id and its token are authoritative and persisted, even if consent
        // (and the save) raced ahead of this message on an invite-preview accept.
        assignedPeerId = message.peerId;
        assignedRejoinToken = message.rejoinToken;
        client.setPeerId(message.peerId);
        updateSession({ peerId: message.peerId, rejoinToken: message.rejoinToken });
        if (message.iceServers && message.iceServers.length > 0) {
          iceServers = message.iceServers;
          peer.useIceServers(iceServers);
        }
        try {
          services.validateMint(message.mintUrl);
        } catch (error) {
          if (error instanceof MintMismatchError) {
            state.sessionMint = error.sessionMintUrl;
            state.mismatch = true;
            return;
          }
          throw error;
        }
        if (typeof message.rateSatsPerInterval === 'number') rate = message.rateSatsPerInterval;
        if (typeof message.intervalSeconds === 'number') interval = message.intervalSeconds;
        if (typeof message.freeSeconds === 'number' && Number.isFinite(message.freeSeconds)) {
          freeSeconds = Math.max(0, Math.floor(message.freeSeconds));
        }
        showConfirm(rate, interval, message.mintUrl);
        void decision.then(accepted => {
          if (!accepted || !active()) return;
          ui.setStatus('preparing wallet…');
          // Once preparation starts, its own wallet rollback/completion remains
          // independent of this view. Only late status/error display is suppressed.
          void preparePayments().then(() => {
            if (active() && !tutorOfferArrived) ui.setStatus('wallet ready — waiting for tutor…');
          }).catch(error => {
            if (!active()) return;
            if (sessionId !== null && payments.hasPendingPayment(sessionId)) ui.showError('Payment settlement pending. Retrying when connected.');
            else if (payments.hasPendingPreparation()) ui.showError('Wallet preparation pending. Leave and return to the app to recover reserved funds.');
            else if (payments.getBalance() < rate) waitForFunds();
            else ui.showError(`Pre-split failed: ${error instanceof Error ? error.message : String(error)}`);
          });
        });
        break;
      case 'offer':
        recovery.expectPeer();
        // A later offer means the tutor rebuilt its connection (for example after a page
        // reload). The old peer already carries our tracks, so answer on a fresh one.
        // Swap synchronously so the tutor's trickled candidates reach the new peer.
        if (tutorOfferArrived) renewPeer();
        tutorOfferArrived = true;
        void handleOffer(message.sdp as NegotiationDescription, ++offerGeneration);
        break;
      case 'ice_candidate':
        void peer.addIceCandidate(message.candidate as RTCIceCandidateInit);
        break;
      case 'error':
        if (message.code === 'SESSION_NOT_FOUND' || message.code === 'REJOIN_UNAUTHORIZED' || message.code === 'PEER_NOT_FOUND') {
          clearSession();
          recovery.fail('This session membership has expired or could not be restored. Return to the app to join again.', false);
          break;
        }
        ui.showError(`Signaling error: ${message.code}${message.message !== undefined ? ' -- ' + message.message : ''}`);
        break;
      case 'session_ended':
        endSession();
        break;
    }
  });

  room.onDispose(() => {
    ended = true;
    recovery.dispose();
    decide(false);
    for (const finish of mediaWaits) finish();
    stopCountdown();
    clearFundingWait();
    releaseChannel();
    stopMedia();
    client.disconnect();
  });

  return {
    async topUp(amount, onInvoice, signal) {
      const result = await services.deposit(amount, onInvoice, signal);
      if (result === 'paid' && active()) {
        // Settlement survives closing the panel. Preparation must finish before new debits.
        if (preparing) await preparing.catch(() => { /* preparePayments retries below. */ });
        try { await preparePayments(); }
        catch (error) {
          throw new Error(`Deposit credited, but payments could not be prepared: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      return result;
    },
    resumeMedia() {},
    leave() {
      if (sessionId !== null) client.send({ type: 'end_session', sessionId });
      endSession();
    },
    acceptJoin() { decide(true); },
    cancelJoin() { decide(false); },
    start() {},
    invoiceChanged() {},
    async payInvoice() {},
    finishCeremony() {},
  };
}
