import { describe, expect, it } from 'vitest';
import { planComputerAnswer, type TrainingDifficulty } from '../../src/lib/trainingBattle';
import type { AnswerChoice } from '../../src/types';

const correct: AnswerChoice = { id: 'right', question_id: 'q', choice_text: 'Correct choice', is_correct: true, sort_order: 0 };
const wrong: AnswerChoice = { id: 'wrong', question_id: 'q', choice_text: 'Incorrect choice', is_correct: false, sort_order: 1 };
const choices = [correct, wrong];

function rolls(skill: number, delay = 0.5) {
  const sequence = [skill, 0, delay];
  return () => sequence.shift() ?? 0;
}

describe('training computer', () => {
  it.each([
    ['easy', 0.4], ['normal', 0.65], ['hard', 0.85],
  ] as const)('uses the configured %s threshold and selects an option with the intended grade', (difficulty, threshold) => {
    expect(planComputerAnswer(choices, difficulty, 30_000, rolls(threshold - 0.001)).choice).toEqual(correct);
    expect(planComputerAnswer(choices, difficulty, 30_000, rolls(threshold)).choice).toEqual(wrong);
  });

  it('varies delays and caps them before even a short deadline', () => {
    const levels: TrainingDifficulty[] = ['easy', 'normal', 'hard'];
    for (const difficulty of levels) {
      const early = planComputerAnswer(choices, difficulty, 30_000, rolls(0.2, 0));
      const late = planComputerAnswer(choices, difficulty, 30_000, rolls(0.2, 0.999));
      expect(early.delayMs).toBeGreaterThan(0);
      expect(late.delayMs).toBeGreaterThan(early.delayMs);
      expect(late.delayMs).toBeLessThan(30_000);
      expect(planComputerAnswer(choices, difficulty, 1000, rolls(0.2, 0.999)).delayMs).toBe(900);
    }
  });

  it('leaves the computer answer empty when the intended grade has no matching choice', () => {
    expect(planComputerAnswer([correct], 'easy', 30_000, rolls(0.7)).choice).toBeNull();
  });
});
