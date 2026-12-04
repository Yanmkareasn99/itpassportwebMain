import type { AnswerChoice } from '../types';

const difficultySettings = {
  easy: { correctChance: 0.4, responseMs: [4500, 14000] },
  normal: { correctChance: 0.65, responseMs: [3000, 11000] },
  hard: { correctChance: 0.85, responseMs: [2000, 7500] },
};

export type TrainingDifficulty = keyof typeof difficultySettings;

export function planComputerAnswer(
  choices: readonly AnswerChoice[], difficulty: TrainingDifficulty, durationMs: number, random = Math.random,
) {
  const { correctChance, responseMs: [fastest, slowest] } = difficultySettings[difficulty];
  const shouldAnswerCorrectly = random() < correctChance;
  const eligibleChoices = choices.filter(choice => choice.is_correct === shouldAnswerCorrectly);
  const choice = eligibleChoices[Math.floor(random() * eligibleChoices.length)] ?? null;
  const delayMs = Math.min(Math.floor(durationMs * 0.9), Math.round(fastest + random() * (slowest - fastest)));
  return { choice, delayMs };
}
