import { describe, expect, it } from 'vitest';
import { calculateEloDeltas, roundEloDelta } from '../../src/lib/elo';

describe('Elo rating previews', () => {
  it.each([
    [0, 16, 0, -16],
    [100, 12, -4, -20],
    [200, 8, -8, -24],
    [300, 5, -11, -27],
    [400, 3, -13, -29],
  ])('uses equal-and-opposite transfers for a %i RP gap', (gap, win, draw, loss) => {
    const stronger = 1000 + gap;

    expect(calculateEloDeltas(stronger, 1000, 'win')).toMatchObject({ deltaA: win, deltaB: -win });
    expect(calculateEloDeltas(stronger, 1000, 'draw')).toMatchObject({ deltaA: draw, deltaB: -draw || 0 });
    expect(calculateEloDeltas(stronger, 1000, 'loss')).toMatchObject({ deltaA: loss, deltaB: -loss });
    expect(calculateEloDeltas(1000, stronger, 'win')).toMatchObject({ deltaA: -loss, deltaB: loss });
  });

  it('uses the logistic expectation without rounding to a display precision', () => {
    expect(calculateEloDeltas(1400, 1200, 'win').expectedA).toBeCloseTo(0.7597469266479578, 14);
  });

  it('rounds positive and negative half-integers away from zero', () => {
    expect(roundEloDelta(4.5)).toBe(5);
    expect(roundEloDelta(-4.5)).toBe(-5);
    expect(roundEloDelta(-0.4)).toBe(0);
    expect(calculateEloDeltas(1400, 1000, 'draw', 11)).toMatchObject({ deltaA: -5, deltaB: 5 });
    expect(calculateEloDeltas(1000, 1400, 'draw', 11)).toMatchObject({ deltaA: 5, deltaB: -5 });
    expect(calculateEloDeltas(1000, 1000, 'loss', 31)).toMatchObject({ deltaA: -16, deltaB: 16 });
  });

  it('handles large rating gaps and the odd-K draw at the full integer range', () => {
    expect(calculateEloDeltas(2147483647, -2147483648, 'win')).toEqual({ expectedA: 1, deltaA: 0, deltaB: 0 });
    expect(calculateEloDeltas(-2147483648, 2147483647, 'win')).toEqual({ expectedA: 0, deltaA: 32, deltaB: -32 });
    expect(calculateEloDeltas(2147483647, -2147483648, 'draw', 31)).toMatchObject({ deltaA: -15, deltaB: 15 });
  });

  it('requires a positive integer K-factor', () => {
    expect(() => calculateEloDeltas(1000, 1000, 'draw', 0)).toThrow(RangeError);
    expect(() => calculateEloDeltas(1000, 1000, 'draw', 1.5)).toThrow(RangeError);
  });
});
