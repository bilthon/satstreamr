import type { NegotiationDescription } from '../types/signaling.js';
import type { CashOut, CashOutQuote } from '../payments/session-payments.js';
import type { DataChannel } from '../lib/data-channel.js';
import { saveSession, loadSession, updateSession, clearSession, loadStreamTerms, clearStreamTerms } from '../lib/session-storage.js';
import { ConnectionRecovery } from '../lib/connection-recovery.js';
import type { MintGrace } from '../types/session.js';
import { createInviteUrl } from '../lib/session-invite.js';
import { wireSharedPeerHandlers } from '../lib/peer-setup.js';
import { playTipSound } from '../lib/tip-sound.js';
import { formatElapsed, type RoomActions, type RoomContext } from './use-room.js';

export function useTutor(room: RoomContext): RoomActions {
  const { state, services, ui } = room;
  const client = services.createClient();
  let peer = services.createPeer();
  let iceServers: RTCIceServer[] | undefined;
  const initialMedia = services.takeInitialMedia?.();
  const mediaSelection = initialMedia?.selection ?? loadSession()?.mediaSelection ?? { source: 'camera' as const, microphone: true };
  state.mediaSource = mediaSelection.source;
  let localStream: MediaStream | null = initialMedia?.stream ?? null;
  let viewerWaitingForMedia = false;
  let dataChannel: DataChannel | null = null;
  let signalingReady = false;
  let startRequested = false;
  let ended = false;
  let totalSats = 0;
  let totalChunks = 0;
  let elapsedTimer: ReturnType<typeof setInterval> | undefined;
  let invoiceTimer: ReturnType<typeof setInterval> | undefined;
  let fundingTimer: ReturnType<typeof setInterval> | undefined;
  let mintGrace: MintGrace | null = null;
  let cashOut: CashOut | undefined;
  let finishGoLive: (() => void) | undefined;

  const active = (): boolean => room.alive() && !ended && state.connection.kind !== 'failed';
  const recovery = new ConnectionRecovery(value => { state.connection = value; }, () => {
    ui.setStatus('connection lost');
    ui.setDcStatus('closed');
    stopElapsed();
    clearFundingWait();
    room.setMintDeadline(null);
    stopMedia();
    client.disconnect();
  });
  const receiver = services.createReceiver({
    sendMessage(message) {
      if (active()) {
        if (message.type === 'payment_pending') beginMintGrace(message.chunkId);
        if (message.type === 'payment_ack') finishMintGrace(message.chunkId);
      }
      if (room.alive()) dataChannel!.sendMessage(message);
    },
    onReceived(amount) {
      totalSats += amount;
      totalChunks++;
      if (!active()) return;
      playTipSound();
      state.satsReceived = totalSats;
      state.paymentFloat = amount;
      const animation = ++state.paymentAnimation;
      room.later(() => {
        // Replaced badges own their timeout; an old receipt must not erase a new one.
        if (state.paymentAnimation === animation) state.paymentFloat = null;
      }, 750);
    },
    onRestored(amount, chunks) {
      totalSats = amount;
      totalChunks = chunks;
      state.satsReceived = amount;
    },
    onReady() { if (active() && mintGrace === null) state.paused = false; },
  });

  function publishMintGrace(chunkId: number): void {
    if (dataChannel?.isOpen) dataChannel.sendMessage({ type: 'mint_status', chunkId, deadline: mintGrace?.deadline ?? null });
  }

  function beginMintGrace(chunkId: number, deadline = Date.now() + 30_000): void {
    if (mintGrace === null) {
      mintGrace = { chunkId, deadline };
      state.paused = true;
      room.setMintDeadline(deadline, () => setStreamEnabled(false));
    }
    updateSession({ mintGrace });
    publishMintGrace(mintGrace.chunkId);
  }

  function finishMintGrace(chunkId: number): void {
    if (mintGrace?.chunkId !== chunkId) return;
    updateSession({ mintGrace: undefined });
    mintGrace = null;
    room.setMintDeadline(null);
    state.paused = false;
    setStreamEnabled(true);
    publishMintGrace(chunkId);
  }

  function clearFundingWait(): void {
    clearInterval(fundingTimer);
    fundingTimer = undefined;
    state.fundingRemaining = null;
  }

  function setStreamEnabled(enabled: boolean): void {
    const allowed = enabled && state.fundingRemaining === null && state.mintRecovery.kind !== 'paused';
    localStream?.getTracks().forEach(track => { track.enabled = allowed; });
  }

  function stopElapsed(): void {
    clearInterval(elapsedTimer);
    elapsedTimer = undefined;
  }

  function clearInvoiceCountdown(): void {
    clearInterval(invoiceTimer);
    invoiceTimer = undefined;
    state.invoiceCountdown = '';
    state.invoiceUrgent = false;
  }

  function stopMedia(): void {
    peer.close();
    localStream?.getTracks().forEach(track => track.stop());
  }

  async function startMedia(userGesture = false): Promise<void> {
    if (!active() || state.mediaRecovery.kind === 'requesting') return;
    if (!localStream && mediaSelection.source === 'screen' && !userGesture) {
      state.mediaRecovery = { kind: 'required' };
      return;
    }
    state.mediaRecovery = { kind: 'requesting' };
    try {
      const stream = localStream ?? await peer.initMedia(mediaSelection);
      // A permission prompt can resolve after Leave/unmount. Do not leak tracks.
      if (!active()) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      localStream = stream;
      setStreamEnabled(true);
      const video = room.localVideo();
      if (video) video.srcObject = stream;
      state.mediaRecovery = { kind: 'idle' };
      if (viewerWaitingForMedia) {
        viewerWaitingForMedia = false;
        void viewerJoined();
      }
    } catch (error) {
      if (active()) state.mediaRecovery = { kind: 'failed', message: error instanceof Error ? error.message : String(error) };
    }
  }

  function endSession(): void {
    ended = true;
    recovery.dispose();
    client.disconnect();
    stopMedia();
    stopElapsed();
    finishGoLive?.();
    state.goLive = false;
    state.mediaRecovery = { kind: 'idle' };
    clearFundingWait();
    state.exitVisible = false;
    if (!state.summaryVisible) {
      room.showSummary(totalSats, totalChunks);
      // Preserve capture-at-summary semantics rather than capturing at Pay.
      cashOut = services.wallet.createCashOut();
      if (cashOut.hasFunds) {
        void cashOut.explain().then(limit => {
          if (!room.alive()) return;
          state.cashoutFunds = {
            balance: limit.balance,
            meltFee: limit.inputFee,
            lightning: limit.lightningBuffer,
            estimated: true,
            maxInvoice: limit.maxAmount,
          };
        }).catch(error => {
          console.warn('[tutor] could not explain cash-out fees:', error);
        });
      }
    }
  }

  function sendCreateSession(): void {
    ui.setStatus('connected -- creating session…');
    client.send({ type: 'create_session', mintUrl: services.mintUrl, ...room.getRate() });
  }

  function playCeremony(): Promise<void> {
    return new Promise(resolve => {
      let finished = false;
      finishGoLive = () => {
        if (finished) return;
        finished = true;
        state.goLive = false;
        state.goLiveFade = false;
        resolve();
      };
      state.goLive = true;
      state.goLiveLabel = false;
      const steps = [3, 2, 1];
      let index = 0;
      const next = (): void => {
        if (!active()) return;
        if (index < steps.length) {
          state.goLiveDigit = steps[index++]!;
          room.later(next, 700);
        } else {
          state.goLiveDigit = null;
          state.goLiveLabel = true;
          room.later(() => {
            state.goLiveFade = true;
            room.later(() => finishGoLive?.(), 500);
          }, 800);
        }
      };
      next();
    });
  }

  function sessionCreated(id: string, peerId: string, rejoinToken: string): void {
    mintGrace = null;
    room.setMintDeadline(null);
    receiver.reset(id);
    state.sessionId = id;
    state.rateVisible = false;
    client.setSessionId(id);
    client.setPeerId(peerId);
    client.setRejoinToken(rejoinToken);
    const invite = createInviteUrl({ sessionId: id, mintUrl: services.mintUrl, ...room.getRate() });
    saveSession({ sessionId: id, peerId, role: 'tutor', chunkCount: 0, totalSatsPaid: 0, rejoinToken, inviteUrl: invite, mediaSelection });

    // Media permission and ceremony run in parallel, as before.
    void startMedia();
    void playCeremony().then(() => {
      if (!active()) return;
      state.inviteId = id;
      state.inviteUrl = invite;
      state.inviteVisible = true;
      state.exitVisible = true;
      ui.setStatus('session created -- waiting for viewer…');
    });
  }

  let offerId: string | undefined;

  function setupPeer(): void {
    const owner = peer;
    wireSharedPeerHandlers(peer, () => state.sessionId, client, ui.setStatus, room.remoteVideo(), ice => {
        if (ice === 'connected' || ice === 'completed') recovery.restored('peer');
        else if (ice === 'disconnected' || ice === 'failed' || ice === 'closed') {
          if (recovery.lost('peer')) client.reconnect();
        }
      }, () => active() && owner === peer);
    peer.onDataChannel = event => {
      if (!active() || owner !== peer) return;
      recovery.restored('channel');
      dataChannel = services.createChannel(event.channel);
      ui.setDcStatus('open');
      if (elapsedTimer === undefined) {
        room.startTimer();
        elapsedTimer = setInterval(() => { state.elapsed = formatElapsed(room.elapsedSeconds()); }, 1000);
      }
      room.showStats();
      state.paused = mintGrace !== null;
      state.videoDelivery = 'live';
      if (mintGrace) publishMintGrace(mintGrace.chunkId);

      event.channel.onclose = () => {
        if (!active() || owner !== peer) return;
        ui.setDcStatus('closed');
        stopElapsed();
        if (recovery.lost('channel')) client.reconnect();
      };
      dataChannel.onMessage(message => {
        if (!active()) return;
        if (message.type === 'viewer_status') {
          if (message.status === 'outOfSats') {
            clearFundingWait();
            setStreamEnabled(false);
            const deadline = Math.min(message.deadline, Date.now() + 60_000);
            const tick = (): void => {
              state.fundingRemaining = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
              if (state.fundingRemaining === 0) {
                if (state.sessionId !== null) client.send({ type: 'end_session', sessionId: state.sessionId });
                endSession();
              }
            };
            fundingTimer = setInterval(tick, 1000);
            tick();
          } else {
            if (message.status === 'live') {
              clearFundingWait();
              setStreamEnabled(true);
            }
            state.videoDelivery = message.status === 'live' ? 'live' : 'frozen';
          }
          return;
        }
        if (message.type === 'session_paused') {
          state.paused = true;
          return;
        }
        if (message.type === 'token_payment' && dataChannel !== null) {
          // Already-started receipt/credit remains wallet-owned after teardown.
          void receiver.receive(message.chunkId, message.encodedToken);
        }
      });
    };
  }

  async function viewerJoined(): Promise<void> {
    if (state.sessionId === null) {
      ui.showError('viewer_joined received but sessionId is unknown');
      return;
    }
    if (localStream === null) {
      viewerWaitingForMedia = true;
      return;
    }
    ui.setStatus('viewer joined -- creating offer…');
    recovery.expectPeer();
    const previous = peer;
    peer = services.createPeer();
    previous.close();
    setupPeer();
    if (iceServers) peer.useIceServers(iceServers);
    dataChannel = null;
    const owner = peer;

    try {
      // The payment channel must be negotiated before the initial offer.
      peer.createPaymentChannel();
      ui.setDcStatus('connecting…');
      const offer = await owner.createOffer(localStream);
      if (!active() || owner !== peer) return;
      offerId = crypto.randomUUID();
      client.send({ type: 'offer', sessionId: state.sessionId, sdp: { type: offer.type, sdp: offer.sdp, offerId } });
      ui.setStatus('offer sent -- waiting for answer…');
    } catch (error) {
      if (active() && owner === peer) ui.showError(`Failed to create offer: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  function setCashoutStatus(text: string, error = false): void {
    if (!room.alive()) return;
    state.cashoutStatus = text;
    state.cashoutError = error;
    state.cashoutAmount = null;
  }

  function validInvoice(invoice: string): boolean {
    const prefix = services.isDev ? 'lnbcrt' : 'lnbc';
    if (invoice.toLowerCase().startsWith(prefix)) return true;
    setCashoutStatus(`Invalid invoice — expected a ${services.isDev ? 'regtest' : 'mainnet'} invoice (${prefix}…)`, true);
    return false;
  }

  function invoiceChanged(): void {
    if (!cashOut) return;
    clearInvoiceCountdown();
    setCashoutStatus('');
    const invoice = state.invoice.trim();
    if (!invoice || !validInvoice(invoice)) return;
    let remaining = 600;
    state.invoiceCountdown = '600s';
    invoiceTimer = setInterval(() => {
      remaining--;
      if (remaining <= 0) {
        clearInvoiceCountdown();
        state.invoiceCountdown = 'expired';
        state.invoiceUrgent = true;
      } else {
        state.invoiceCountdown = `${remaining}s`;
        state.invoiceUrgent = remaining <= 60;
      }
    }, 1000);
  }

  async function payInvoice(): Promise<void> {
    if (!cashOut || state.cashoutDisabled) return;
    const invoice = state.invoice.trim();
    if (!invoice) {
      setCashoutStatus('Please paste a Lightning invoice first.', true);
      return;
    }
    if (!validInvoice(invoice)) return;
    if (!cashOut.hasFunds) {
      setCashoutStatus('No accumulated proofs to pay with.', true);
      return;
    }
    state.cashoutDisabled = true;
    setCashoutStatus('Fetching quote…');
    let quote: CashOutQuote;
    try {
      quote = await cashOut.quote(invoice);
    } catch (error) {
      setCashoutStatus(error instanceof Error ? error.message : String(error), true);
      if (room.alive()) state.cashoutDisabled = false;
      return;
    }
    if (room.alive()) {
      state.cashoutStatus = '';
      state.cashoutAmount = quote.amount;
      if (state.cashoutFunds) {
        state.cashoutFunds = {
          ...state.cashoutFunds,
          meltFee: quote.inputFee,
          lightning: quote.feeReserve,
          estimated: false,
        };
      }
    }

    // View disposal cannot abandon a submitted quote/payment. Only presentation
    // updates are gated; the application interface retains settlement ownership.
    try {
      const result = await quote.pay();
      if (!room.alive()) return;
      if (result.paid) {
        clearInvoiceCountdown();
        state.invoice = '';
        const note = result.changeSats > 0 ? ` (${result.changeSats} sats change returned)` : '';
        setCashoutStatus(`✓ Payment sent!${note}`);
      } else {
        setCashoutStatus('Invoice unpaid. Reserved funds returned.', true);
        state.cashoutDisabled = false;
      }
    } catch (error) {
      setCashoutStatus(error instanceof Error ? error.message : String(error), true);
      if (room.alive()) state.cashoutDisabled = false;
    }
  }

  setupPeer();

  // Terms chosen on the go-live page replace the in-room rate form: the session
  // auto-creates with them once, and they never change after this navigation.
  const goLiveTerms = loadStreamTerms();
  if (goLiveTerms !== null) {
    state.rateSats = String(goLiveTerms.rateSats);
    state.rateInterval = String(goLiveTerms.intervalSeconds);
    state.freeSeconds = String(goLiveTerms.freePreviewSeconds);
    state.rateVisible = false;
    startRequested = true;
    clearStreamTerms();
  }

  void services.wallet.estimateReceiptFee().then(fee => {
    if (room.alive()) state.receiptFee = fee;
  }).catch(error => {
    console.warn('[tutor] could not fetch mint fee info:', error);
    if (room.alive()) state.feeUnavailable = true;
  });

  client.onConnect(() => {
    if (!active()) return;
    recovery.restored('signaling');
    const existing = loadSession();
    if (existing !== null) {
      client.setSessionId(existing.sessionId);
      client.setPeerId(existing.peerId);
      if (existing.rejoinToken !== undefined) client.setRejoinToken(existing.rejoinToken);
      ui.setStatus('reconnecting -- rejoining session…');
      client.send({ type: 'rejoin_session', sessionId: existing.sessionId, peerId: existing.peerId, rejoinToken: existing.rejoinToken ?? '' });
    } else {
      signalingReady = true;
      ui.setStatus('connected -- configure rate and click Start Session');
      if (startRequested) sendCreateSession();
    }
  });
  client.onDisconnecting(() => {
    if (!active()) return;
    recovery.lost('signaling');
    ui.setStatus('reconnecting…');
  });
  client.onDisconnect(() => ui.setStatus('disconnected'));
  client.onReconnected(() => {
    if (!active()) return;
    recovery.restored('signaling');
    const saved = loadSession();
    ui.setStatus(saved ? `reconnected -- session ${saved.sessionId}` : 'reconnected');
  });
  client.onMessage(message => {
    if (!active()) return;
    switch (message.type) {
      case 'session_created':
        if (message.iceServers && message.iceServers.length > 0) iceServers = message.iceServers;
        sessionCreated(message.sessionId, message.peerId, message.rejoinToken);
        break;
      case 'viewer_joined':
        if (message.iceServers && message.iceServers.length > 0) iceServers = message.iceServers;
        void viewerJoined();
        break;
      case 'answer':
        {
          // Two offers can cross when both sides reconnect. Applying the first answer to the
          // second offer leaves the connection stuck, because its real answer is then refused.
          const { offerId: answered, ...answer } = message.sdp as NegotiationDescription;
          if (answered === undefined || answered === offerId) void peer.handleAnswer(answer);
        }
        break;
      case 'ice_candidate':
        void peer.addIceCandidate(message.candidate as RTCIceCandidateInit);
        break;
      case 'session_ended':
        endSession();
        break;
      case 'error':
        if (message.code === 'SESSION_NOT_FOUND' || message.code === 'REJOIN_UNAUTHORIZED' || message.code === 'PEER_NOT_FOUND') {
          clearSession();
          recovery.fail('This session membership has expired or could not be restored. Return to the app to start a new session.', false);
        } else {
          console.error('[tutor] signaling error:', message.code, message.message);
        }
        break;
      case 'session_rejoined': {
        recovery.expectPeer();
        receiver.reset(message.sessionId);
        state.sessionId = message.sessionId;
        client.setSessionId(message.sessionId);
        client.setPeerId(message.peerId);
        client.setRejoinToken(message.rejoinToken);
        const saved = loadSession();
        const inviteUrl = saved?.inviteUrl;
        saveSession({ sessionId: message.sessionId, peerId: message.peerId, role: 'tutor', chunkCount: totalChunks, totalSatsPaid: totalSats, rejoinToken: message.rejoinToken, mediaSelection,
          ...(inviteUrl !== undefined ? { inviteUrl } : {}),
          ...(saved?.mintGrace !== undefined ? { mintGrace: saved.mintGrace } : {}) });
        if (saved?.mintGrace) beginMintGrace(saved.mintGrace.chunkId, saved.mintGrace.deadline);
        state.rateVisible = false;
        state.exitVisible = true;
        if (inviteUrl !== undefined) {
          state.inviteId = message.sessionId;
          state.inviteUrl = inviteUrl;
          state.inviteVisible = true;
        }
        ui.setStatus('rejoined session — starting media…');
        viewerWaitingForMedia = true;
        void startMedia();
        break;
      }
    }
  });

  room.onDispose(() => {
    ended = true;
    recovery.dispose();
    stopElapsed();
    clearInvoiceCountdown();
    clearFundingWait();
    finishGoLive?.();
    stopMedia();
    client.disconnect();
  });

  return {
    async topUp() { return 'cancelled'; },
    resumeMedia() { void startMedia(true); },
    start() {
      state.startDisabled = true;
      startRequested = true;
      if (signalingReady) sendCreateSession();
      else ui.setStatus('connecting… session will start when ready');
    },
    leave() {
      if (state.sessionId !== null) client.send({ type: 'end_session', sessionId: state.sessionId });
      endSession();
    },
    invoiceChanged,
    payInvoice,
    finishCeremony() { if (state.goLiveFade) finishGoLive?.(); },
    acceptJoin() {},
    cancelJoin() {},
  };
}
