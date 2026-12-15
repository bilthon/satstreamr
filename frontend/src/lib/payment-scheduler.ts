/**
 * payment-scheduler.ts
 *
 * Automatic payment loop for satstreamr viewers.
 *
 * - Self-scheduling via setTimeout (never setInterval) to avoid drift.
 * - Strict one-token-at-a-time: skips the next tick if a payment ack is still
 *   pending from the previous send.
 * - Retry logic: if no ack arrives within ACK_TIMEOUT_MS, resends the same
 *   encoded token. Repeated timeouts pause new spending but keep settling that token.
 * - Budget is derived from getBalance() — the wallet store is the single source
 *   of truth. No local budgetRemaining counter.
 * - State (chunkId, totalSatsPaid) is persisted via an injected onStateChange
 *   callback so this module has zero DOM dependencies and remains fully
 *   testable in a node environment.
 */

import type { PaymentSource, PaymentTransport } from '../payments/ports.js';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface PaymentSchedulerOpts {
  /** Rechecked synchronously before reserving new funds. In-flight settlement is independent. */
  canPay?: () => boolean;
  intervalSecs: number;
  chunkSats: number;
  /** Wait before the first charge. Defaults to intervalSecs. Later charges use intervalSecs. */
  initialDelaySecs?: number;
  /** Initial chunkId — caller loads this from session storage. */
  initialChunkId?: number;
  /** Initial totalSatsPaid — caller loads this from session storage. */
  initialTotalSatsPaid?: number;
  /** Called after every state change so the caller can persist to storage. */
  onStateChange?: (state: SchedulerState) => void;
}

export interface SchedulerState {
  chunkId: number;
  totalSatsPaid: number;
}

// How long (ms) to wait for a payment_ack before retrying.
const ACK_TIMEOUT_MS = 5_000;

// ---------------------------------------------------------------------------
// PaymentScheduler
// ---------------------------------------------------------------------------

export class PaymentScheduler {
  private readonly dc: PaymentTransport;
  private readonly paymentSource: PaymentSource;
  private readonly opts: Readonly<Required<PaymentSchedulerOpts>>;

  // Mutable scheduler state
  private chunkId: number;
  private totalSatsPaid: number;

  private running = false;
  private pending = false;
  private awaitingFirstTick = true;

  // setTimeout handles
  private intervalHandle: ReturnType<typeof setTimeout> | null = null;
  private ackTimeoutHandle: ReturnType<typeof setTimeout> | null = null;

  // Retry tracking: number of times the current chunkId has been sent
  private retryCount = 0;
  private recovering = false;
  // The encoded token for the current in-flight chunk (reused on retry)
  private inflightEncodedToken: string | null = null;

  // Listeners
  private budgetExhaustedListeners: Array<() => void> = [];
  private paymentFailureListeners: Array<(reason: string) => void> = [];
  private chunkPaidListeners: Array<(chunkId: number, totalPaid: number, balance: number) => void> = [];

  constructor(
    dataChannel: PaymentTransport,
    paymentSource: PaymentSource,
    opts: PaymentSchedulerOpts,
  ) {
    this.dc = dataChannel;
    this.paymentSource = paymentSource;

    // Apply defaults for optional fields
    this.opts = {
      ...opts,
      canPay: opts.canPay ?? (() => true),
      initialChunkId: opts.initialChunkId ?? 0,
      initialTotalSatsPaid: opts.initialTotalSatsPaid ?? 0,
      initialDelaySecs: opts.initialDelaySecs ?? opts.intervalSecs,
      onStateChange: opts.onStateChange ?? (() => undefined),
    };

    this.chunkId = this.opts.initialChunkId;
    this.totalSatsPaid = this.opts.initialTotalSatsPaid;
    this.inflightEncodedToken = paymentSource.getPendingPayment?.() ?? null;

    // Wire up incoming ack/nack handler
    this.dc.onMessage((msg) => {
      if (msg.type === 'payment_ack') {
        this.handleAck(msg.chunkId);
      } else if (msg.type === 'payment_nack') {
        this.handleNack(msg.chunkId, msg.reason);
      } else if (msg.type === 'payment_pending' && msg.chunkId === this.chunkId && this.inflightEncodedToken !== null) {
        this.reportRecovery(msg.reason);
      }
    });
  }

  // ---------------------------------------------------------------------------
  // Public API
  // ---------------------------------------------------------------------------

  start(): void {
    if (this.running) return;
    this.running = true;
    if (this.inflightEncodedToken !== null) {
      this.awaitingFirstTick = false;
      void this.sendChunk(this.chunkId, this.inflightEncodedToken);
    } else {
      this.scheduleNext();
    }
  }

  stop(): void {
    this.running = false;
    if (this.intervalHandle !== null) {
      clearTimeout(this.intervalHandle);
      this.intervalHandle = null;
    }
    this.clearAckTimeout();
  }

  onBudgetExhausted(cb: () => void): void {
    this.budgetExhaustedListeners.push(cb);
  }

  onPaymentFailure(cb: (reason: string) => void): void {
    this.paymentFailureListeners.push(cb);
  }

  onChunkPaid(cb: (chunkId: number, totalPaid: number, balance: number) => void): void {
    this.chunkPaidListeners.push(cb);
  }

  // ---------------------------------------------------------------------------
  // Private helpers
  // ---------------------------------------------------------------------------

  private scheduleNext(): void {
    if (!this.running) return;
    const delaySecs = this.awaitingFirstTick ? this.opts.initialDelaySecs : this.opts.intervalSecs;
    this.awaitingFirstTick = false;
    this.intervalHandle = setTimeout(() => {
      void this.tick();
    }, delaySecs * 1000);
  }

  private async tick(): Promise<void> {
    this.intervalHandle = null;

    if (!this.running) return;

    if (this.pending) {
      console.warn('[payment-scheduler] tick fired while payment is still pending — skipping');
      this.scheduleNext();
      return;
    }

    if (!this.opts.canPay()) {
      this.scheduleNext();
      return;
    }

    // Check available balance before preparing a payment.
    if (this.paymentSource.getBalance() < this.opts.chunkSats) {
      this.fireBudgetExhausted();
      return;
    }

    const chunkId = this.chunkId;

    // Preparation spends/reserves funds synchronously before transmission.
    let encodedToken: string;
    try {
      encodedToken = this.paymentSource.preparePayment(this.opts.chunkSats);
    } catch (err: unknown) {
      const reason = err instanceof Error ? err.message : String(err);
      console.error('[payment-scheduler] selectProofs failed:', reason);
      this.fireFailed(reason);
      return;
    }

    this.inflightEncodedToken = encodedToken;
    this.retryCount = 0;
    await this.sendChunk(chunkId, encodedToken);
  }

  /** Sends a token_payment message and starts the ack timeout. */
  private async sendChunk(chunkId: number, encodedToken: string): Promise<void> {
    this.pending = true;

    try {
      this.dc.sendMessage({ type: 'token_payment', chunkId, encodedToken });
    } catch (err: unknown) {
      const reason = err instanceof Error ? err.message : String(err);
      console.error('[payment-scheduler] sendMessage failed:', reason);
      this.fireFailed(reason);
      return;
    }

    console.log(`[payment-scheduler] sent chunk #${chunkId} (attempt ${this.retryCount + 1})`);

    // Start the ack timeout
    this.ackTimeoutHandle = setTimeout(() => {
      void this.handleAckTimeout(chunkId);
    }, ACK_TIMEOUT_MS);
  }

  private async handleAckTimeout(chunkId: number): Promise<void> {
    this.ackTimeoutHandle = null;

    if (!this.running || !this.pending) return;

    if (this.retryCount > 0) this.reportRecovery('Payment confirmation pending. Retrying the same payment.');
    this.retryCount++;
    if (this.inflightEncodedToken !== null) await this.sendChunk(chunkId, this.inflightEncodedToken);
  }

  private handleAck(ackedChunkId: number): void {
    if (ackedChunkId !== this.chunkId || this.inflightEncodedToken === null) {
      console.warn(
        `[payment-scheduler] received ack for chunk #${ackedChunkId} but expected #${this.chunkId} — ignoring`,
      );
      return;
    }

    try { this.paymentSource.confirmPayment?.(ackedChunkId); }
    catch {
      this.reportRecovery('Could not save payment confirmation. Settlement remains pending.');
      return;
    }
    this.clearAckTimeout();
    this.pending = false;
    this.recovering = false;
    this.inflightEncodedToken = null;

    this.totalSatsPaid += this.opts.chunkSats;
    const paidChunkId = this.chunkId;
    this.chunkId += 1;

    this.persistState();

    const balance = this.paymentSource.getBalance();

    // Notify listeners
    for (const cb of this.chunkPaidListeners) {
      cb(paidChunkId, this.totalSatsPaid, balance);
    }

    if (balance < this.opts.chunkSats) {
      this.fireBudgetExhausted();
      return;
    }

    // Schedule the next payment.
    this.scheduleNext();
  }

  private handleNack(nackedChunkId: number, reason: string): void {
    if (nackedChunkId !== this.chunkId) return;

    this.clearAckTimeout();
    this.pending = false;
    this.inflightEncodedToken = null;

    console.warn(`[payment-scheduler] nack for chunk #${nackedChunkId}: ${reason}`);
    this.fireFailed(`payment_nack for chunk #${nackedChunkId}: ${reason}`);
  }

  private reportRecovery(reason: string): void {
    if (this.recovering) return;
    this.recovering = true;
    try { this.dc.sendMessage({ type: 'session_paused', reason }); } catch { /* The existing token remains pending. */ }
    for (const callback of this.paymentFailureListeners) callback(reason);
  }

  /** Fires onBudgetExhausted listeners and stops. */
  private fireBudgetExhausted(): void {
    for (const cb of this.budgetExhaustedListeners) {
      cb();
    }
    this.stop();
  }

  /** Fires onPaymentFailure listeners, sends session_paused, and stops. */
  private fireFailed(reason: string): void {
    this.pending = false;
    this.clearAckTimeout();

    // Notify the tutor over the data channel.
    try {
      this.dc.sendMessage({ type: 'session_paused', reason });
    } catch {
      // Best effort; channel may already be closed.
    }

    for (const cb of this.paymentFailureListeners) {
      cb(reason);
    }

    this.stop();
  }

  private clearAckTimeout(): void {
    if (this.ackTimeoutHandle !== null) {
      clearTimeout(this.ackTimeoutHandle);
      this.ackTimeoutHandle = null;
    }
  }

  private persistState(): void {
    this.opts.onStateChange({
      chunkId: this.chunkId,
      totalSatsPaid: this.totalSatsPaid,
    });
  }
}
