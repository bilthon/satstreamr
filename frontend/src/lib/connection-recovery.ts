export type ConnectionState =
  | { kind: 'connected' }
  | { kind: 'recovering'; deadline: number }
  | { kind: 'failed'; reason: string; retryable: boolean };

type Link = 'signaling' | 'peer' | 'channel';
const TIMEOUT_REASON = 'The connection could not be restored within 30 seconds.';

export class ConnectionRecovery {
  private state: ConnectionState = { kind: 'connected' };
  private readonly links = { signaling: true, peer: true, channel: true };
  private timer: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;

  constructor(private readonly changed: (state: ConnectionState) => void, private readonly failed: () => void) {}

  expectPeer(): void {
    this.links.peer = false;
    this.links.channel = false;
  }

  lost(link: Link): boolean {
    if (this.disposed || this.state.kind === 'failed') return false;
    this.links[link] = false;
    if (this.state.kind === 'recovering') return false;
    this.state = { kind: 'recovering', deadline: Date.now() + 30_000 };
    this.changed(this.state);
    this.timer = setTimeout(() => this.fail(TIMEOUT_REASON), 30_000);
    return true;
  }

  restored(link: Link): void {
    if (this.disposed || this.state.kind === 'failed') return;
    if (this.state.kind === 'recovering' && Date.now() >= this.state.deadline) {
      this.fail(TIMEOUT_REASON);
      return;
    }
    this.links[link] = true;
    if (this.state.kind === 'recovering' && Object.values(this.links).every(Boolean)) {
      clearTimeout(this.timer);
      this.state = { kind: 'connected' };
      this.changed(this.state);
    }
  }

  fail(reason: string, retryable = true): void {
    if (this.disposed || this.state.kind === 'failed') return;
    clearTimeout(this.timer);
    this.state = { kind: 'failed', reason, retryable };
    this.changed(this.state);
    this.failed();
  }

  dispose(): void {
    this.disposed = true;
    clearTimeout(this.timer);
  }
}
