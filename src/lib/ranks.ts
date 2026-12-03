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

export function getRankProgress(rating: number) {
  const currentIndex = RANK_THRESHOLDS.findIndex(({ minimum }) => rating >= minimum);
  const nextIndex = (currentIndex === -1 ? RANK_THRESHOLDS.length : currentIndex) - 1;
  const nextRank = RANK_THRESHOLDS[nextIndex];
  if (!nextRank) return null;
  const currentMinimum = RANK_THRESHOLDS[nextIndex + 1]?.minimum ?? 0;
  return {
    nextRank: nextRank.tier,
    pointsNeeded: nextRank.minimum - rating,
    percent: Math.max(0, Math.floor(100 * (rating - currentMinimum) / (nextRank.minimum - currentMinimum))),
  };
}
