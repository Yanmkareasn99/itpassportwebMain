export const PLACEMENT_MATCH_COUNT = 5;

export type RankTier = 'unranked' | 'bronze' | 'silver' | 'gold' | 'platinum' | 'diamond' | 'master' | 'grandmaster';

const RANK_THRESHOLDS = [
  { tier: 'grandmaster', minimum: 1800 },
  { tier: 'master', minimum: 1600 },
  { tier: 'diamond', minimum: 1400 },
  { tier: 'platinum', minimum: 1200 },
  { tier: 'gold', minimum: 1000 },
  { tier: 'silver', minimum: 800 },
] as const;

export function getRankTier(rating: number, placementMatchesCompleted: number): RankTier {
  if (placementMatchesCompleted < PLACEMENT_MATCH_COUNT) return 'unranked';
  return RANK_THRESHOLDS.find(({ minimum }) => rating >= minimum)?.tier ?? 'bronze';
}
