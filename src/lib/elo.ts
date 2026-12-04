export const DEFAULT_ELO_K_FACTOR = 32;

export type EloOutcome = 'win' | 'draw' | 'loss';

export function roundEloDelta(value: number) {
  const magnitude = Math.round(Math.abs(value));
  return value < 0 && magnitude > 0 ? -magnitude : magnitude;
}

// For previews and tests. Match settlement uses battle_v3.project_elo and the saved offer.
export function calculateEloDeltas(ratingA: number, ratingB: number, outcome: EloOutcome, kFactor = DEFAULT_ELO_K_FACTOR) {
  if (!Number.isInteger(kFactor) || kFactor <= 0) throw new RangeError('Elo K-factor must be a positive integer');

  const combinedWeight = 1 + 10 ** (Math.abs(ratingB - ratingA) / 400);
  const weakerExpectation = 1 / combinedWeight;
  // Divide K directly to keep exact rational ties when the rating gap is a multiple of 400.
  const smallChange = kFactor / combinedWeight;
  const largerChange = kFactor - Math.ceil(smallChange - 0.5);
  const drawChange = kFactor % 2 === 0
    ? kFactor / 2 - Math.ceil(smallChange - 0.5)
    : Math.floor(kFactor / 2) + 1 - Math.max(1, Math.ceil(smallChange));
  const stronger = { win: roundEloDelta(smallChange), draw: -drawChange, loss: -largerChange };
  const weaker = { win: largerChange, draw: drawChange, loss: -stronger.win };
  const deltaA = (ratingA >= ratingB ? stronger[outcome] : weaker[outcome]) || 0;

  return {
    expectedA: ratingA >= ratingB ? 1 - weakerExpectation : weakerExpectation,
    deltaA,
    deltaB: -deltaA || 0,
  };
}
