import type { MediaSelection } from '../lib/media-capture.js';

export type Role = 'tutor' | 'viewer';

export interface MintGrace {
  chunkId: number;
  deadline: number;
}

export interface SessionState {
  sessionId: string;
  peerId: string;
  role: Role;
  chunkCount: number;
  totalSatsPaid: number;
  /** Epoch ms when the opening free preview ends. Absent when the tutor offered none. */
  freeEndsAt?: number;
  /** Per-membership secret presented to prove ownership on rejoin. */
  rejoinToken?: string;
  /** Tutor only: the invite shown when the session was created, restored after a reload. */
  inviteUrl?: string;
  mediaSelection?: MediaSelection;
  fundingEndsAt?: number | undefined;
  mintGrace?: MintGrace | undefined;
}
