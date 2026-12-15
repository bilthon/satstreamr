/**
 * stream-terms.ts
 *
 * The single source of pricing math for a stream. The streamer picks a rate of
 * `rateSats` every `intervalSeconds`, with an optional free preview. Every price
 * the UI shows (per minute, per hour, top-up presets, join affordability) is
 * derived here so no component re-implements the formula.
 */

export const INTERVALS = [5, 10, 30, 60] as const;
export const FREE_PREVIEWS = [0, 15, 30, 60] as const;

export interface StreamTerms {
  rateSats: number;
  intervalSeconds: (typeof INTERVALS)[number];
  freePreviewSeconds: (typeof FREE_PREVIEWS)[number];
}

/** Sats charged per minute of paid time at these terms. */
export function perMinute(terms: StreamTerms): number {
  return (terms.rateSats * 60) / terms.intervalSeconds;
}

/** Sats charged per hour of paid time at these terms. */
export function perHour(terms: StreamTerms): number {
  return perMinute(terms) * 60;
}

/** Whole minutes of paid time a balance buys at these terms. */
export function minutesCovered(balance: number, terms: StreamTerms): number {
  const rate = perMinute(terms);
  if (rate <= 0) return 0;
  return Math.floor(balance / rate);
}

/** Sats needed to buy a given number of minutes at these terms. */
export function amountForMinutes(minutes: number, terms: StreamTerms): number {
  return Math.round(minutes * perMinute(terms));
}

/**
 * Where a viewer stands against the join gate, given their balance.
 *
 * - `deposit`: the balance can't cover a single payment, so the only path in is
 *   to deposit first.
 * - `topup`: the balance covers at least one payment but less than five minutes
 *   of paid time; joining is allowed but a top up is offered.
 * - `join`: the balance covers five minutes or more.
 */
export type JoinAffordability = 'deposit' | 'topup' | 'join';

export function joinAffordability(balance: number, terms: StreamTerms): JoinAffordability {
  if (balance < terms.rateSats) return 'deposit';
  if (balance < perMinute(terms) * 5) return 'topup';
  return 'join';
}

/** Amounts in the UI read like `1,800` (the sat symbol is rendered separately). */
export function formatSats(amount: number): string {
  return Math.round(amount).toLocaleString('en-US');
}
