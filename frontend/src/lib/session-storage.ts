import type { SessionState } from '../types/session.js';
import { isMediaSelection } from './media-capture.js';
import { INTERVALS, FREE_PREVIEWS, type StreamTerms } from './stream-terms.js';

const SESSION_KEY = 'streaming_session';
const STREAM_TERMS_KEY = 'pending_stream_terms';

export function saveSession(state: SessionState): void {
  sessionStorage.setItem(SESSION_KEY, JSON.stringify(state));
}

export function loadSession(): SessionState | null {
  const raw = sessionStorage.getItem(SESSION_KEY);
  if (raw === null) return null;
  try {
    const saved = JSON.parse(raw) as SessionState;
    if (saved.mediaSelection !== undefined && !isMediaSelection(saved.mediaSelection)) return null;
    return saved;
  } catch {
    return null;
  }
}

export function clearSession(): void {
  sessionStorage.removeItem(SESSION_KEY);
}

export function updateSession(patch: Partial<SessionState>): void {
  const existing = loadSession();
  if (existing === null) return;
  saveSession({ ...existing, ...patch });
}

// --- Stream terms hand-off: the go-live page chooses them, the session page
// reads them once to create the session. They never change mid-session. -------

export function saveStreamTerms(terms: StreamTerms): void {
  sessionStorage.setItem(STREAM_TERMS_KEY, JSON.stringify(terms));
}

export function loadStreamTerms(): StreamTerms | null {
  const raw = sessionStorage.getItem(STREAM_TERMS_KEY);
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const rateSats = parsed['rateSats'];
    const intervalSeconds = parsed['intervalSeconds'];
    const freePreviewSeconds = parsed['freePreviewSeconds'];
    if (
      typeof rateSats !== 'number' || rateSats < 1 ||
      !INTERVALS.includes(intervalSeconds as StreamTerms['intervalSeconds']) ||
      !FREE_PREVIEWS.includes(freePreviewSeconds as StreamTerms['freePreviewSeconds'])
    ) {
      return null;
    }
    return {
      rateSats: Math.floor(rateSats),
      intervalSeconds: intervalSeconds as StreamTerms['intervalSeconds'],
      freePreviewSeconds: freePreviewSeconds as StreamTerms['freePreviewSeconds'],
    };
  } catch {
    return null;
  }
}

export function clearStreamTerms(): void {
  sessionStorage.removeItem(STREAM_TERMS_KEY);
}
