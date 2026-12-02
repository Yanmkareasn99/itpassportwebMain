import { describe, expect, it } from 'vitest';
import { getRankTier } from '../../src/lib/ranks';

describe('getRankTier', () => {
  it.each([
    [1000, 0],
    [1800, 4],
  ])('keeps a player at %i RP with %i placements unranked', (rating, placements) => {
    expect(getRankTier(rating, placements)).toBe('unranked');
  });

  it.each([
    [-16, 'bronze'],
    [799, 'bronze'],
    [800, 'silver'],
    [999, 'silver'],
    [1000, 'gold'],
    [1199, 'gold'],
    [1200, 'platinum'],
    [1399, 'platinum'],
    [1400, 'diamond'],
    [1599, 'diamond'],
    [1600, 'master'],
    [1799, 'master'],
    [1800, 'grandmaster'],
  ])('derives the placed tier at %i RP', (rating, tier) => {
    expect(getRankTier(rating, 5)).toBe(tier);
  });
});
