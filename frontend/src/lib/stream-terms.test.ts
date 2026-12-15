import { describe, expect, it } from 'vitest';
import {
  FREE_PREVIEWS,
  INTERVALS,
  amountForMinutes,
  formatSats,
  joinAffordability,
  minutesCovered,
  perHour,
  perMinute,
  type StreamTerms,
} from './stream-terms.js';

function terms(partial: Partial<StreamTerms> = {}): StreamTerms {
  return { rateSats: 5, intervalSeconds: 5, freePreviewSeconds: 0, ...partial };
}

describe('stream-terms', () => {
  it('exposes the chooseable intervals and free previews', () => {
    expect(INTERVALS).toEqual([5, 10, 30, 60]);
    expect(FREE_PREVIEWS).toEqual([0, 15, 30, 60]);
  });

  it('derives per minute as rate * 60 / interval and per hour from it', () => {
    expect(perMinute(terms({ rateSats: 5, intervalSeconds: 5 }))).toBe(60);
    expect(perHour(terms({ rateSats: 5, intervalSeconds: 5 }))).toBe(3600);
    expect(perMinute(terms({ rateSats: 2, intervalSeconds: 10 }))).toBe(12);
    expect(perMinute(terms({ rateSats: 5, intervalSeconds: 30 }))).toBe(10);
    expect(perMinute(terms({ rateSats: 5, intervalSeconds: 60 }))).toBe(5);
  });

  it('reports whole minutes a balance covers', () => {
    // 60 sats/min: 2,350 sats buys 39 whole minutes.
    expect(minutesCovered(2350, terms())).toBe(39);
    expect(minutesCovered(0, terms())).toBe(0);
    expect(minutesCovered(59, terms())).toBe(0);
    expect(minutesCovered(60, terms())).toBe(1);
  });

  it('prices a number of minutes at the stream rate', () => {
    const t = terms({ rateSats: 5, intervalSeconds: 5 }); // 60 sats/min
    expect(amountForMinutes(10, t)).toBe(600);
    expect(amountForMinutes(30, t)).toBe(1800);
    expect(amountForMinutes(60, t)).toBe(3600);
  });

  describe('joinAffordability', () => {
    const t = terms({ rateSats: 5, intervalSeconds: 5 }); // 60 sats/min, 5 min = 300 sats

    it('requires a deposit when the balance cannot cover one payment', () => {
      expect(joinAffordability(0, t)).toBe('deposit');
      expect(joinAffordability(4, t)).toBe('deposit');
    });

    it('offers a top up when the balance covers a payment but under five minutes', () => {
      expect(joinAffordability(5, t)).toBe('topup');
      expect(joinAffordability(200, t)).toBe('topup');
      expect(joinAffordability(299, t)).toBe('topup');
    });

    it('allows joining once the balance covers five minutes or more', () => {
      expect(joinAffordability(300, t)).toBe('join');
      expect(joinAffordability(2350, t)).toBe('join');
    });
  });

  it('formats amounts with grouping separators, rounded', () => {
    expect(formatSats(1800)).toBe('1,800');
    expect(formatSats(0)).toBe('0');
    expect(formatSats(12.6)).toBe('13');
  });
});
