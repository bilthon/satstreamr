/**
 * session-invite.ts
 *
 * Utilities for encoding and decoding session invite payloads.
 * Invites are base64-encoded JSON objects passed as the `?join=` query param.
 */

export interface InvitePayload {
  sessionId: string;
  rateSatsPerInterval: number;
  intervalSeconds: number;
  mintUrl: string;
  freeSeconds?: number;
}

/**
 * Encode an InvitePayload as a base64 string suitable for use in a URL
 * query parameter.
 */
export function createInvite(payload: InvitePayload): string {
  return btoa(JSON.stringify(payload));
}

/**
 * Build a complete shareable invite URL using the current page origin.
 * Returns a URL of the form: `<origin>/app?join=<encoded-invite>`. The encoded
 * payload carries the full terms so the viewer sees them before accepting. The
 * base64 is percent-encoded so `+` and `/` survive the query string intact.
 */
export function createInviteUrl(payload: InvitePayload): string {
  return `${window.location.origin}/app?join=${encodeURIComponent(createInvite(payload))}`;
}

/**
 * Decode a base64-encoded invite string produced by `createInvite`.
 * Returns the parsed InvitePayload, or null if decoding or validation fails.
 */
export function parseInvite(encoded: string): InvitePayload | null {
  try {
    const json = atob(encoded);
    const parsed: unknown = JSON.parse(json);

    if (parsed === null || typeof parsed !== 'object') {
      return null;
    }

    const obj = parsed as Record<string, unknown>;

    if (
      typeof obj['sessionId'] !== 'string' ||
      typeof obj['rateSatsPerInterval'] !== 'number' ||
      typeof obj['intervalSeconds'] !== 'number' ||
      typeof obj['mintUrl'] !== 'string'
    ) {
      return null;
    }

    const freeSeconds = typeof obj['freeSeconds'] === 'number' && obj['freeSeconds'] >= 0
      ? Math.floor(obj['freeSeconds'])
      : undefined;
    return {
      sessionId: obj['sessionId'],
      rateSatsPerInterval: obj['rateSatsPerInterval'],
      intervalSeconds: obj['intervalSeconds'],
      mintUrl: obj['mintUrl'],
      ...(freeSeconds !== undefined ? { freeSeconds } : {}),
    };
  } catch {
    return null;
  }
}
