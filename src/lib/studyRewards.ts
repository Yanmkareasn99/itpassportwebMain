import { supabase } from './supabase';
import type { MockExamSettings } from './mockExamSettings';

export type PracticeRewardStatus = 'earned' | 'already_claimed' | 'incorrect' | 'ineligible';

export interface GradedPracticeAnswer {
  choice_id: string;
  is_correct: boolean;
  coins_awarded: number;
  reward_status: PracticeRewardStatus;
}

interface ScheduledMockExam extends MockExamSettings {
  exam_id: string;
  question_ids: string[];
  deadline_at: string;
  server_time: string;
}

export interface GradedMockExam {
  correct_answers: number;
  correct_question_ids: string[];
  selected_answers: Record<string, string>;
  time_taken_seconds: number;
  coins_awarded: number;
  already_rewarded: number;
  eligible: boolean;
}

export interface StudyGoalStatus {
  study_date: string;
  target: number;
  answered: number;
  completed: boolean;
  streak_days: number;
}

const tokyoDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit' });

export function getTokyoStudyDate(now = new Date()) {
  return tokyoDate.format(now);
}

export async function submitStudyPracticeAnswer(sessionId: string, questionId: string, choiceId: string): Promise<GradedPracticeAnswer> {
  const { data, error } = await supabase.rpc('submit_study_practice_answer', {
    target_session: sessionId, target_question: questionId, target_choice: choiceId,
  });
  if (error) throw error;
  return data as GradedPracticeAnswer;
}

export async function hasEarnedPracticeReward(questionId: string) {
  const { data, error } = await supabase.rpc('has_earned_practice_reward', { target_question: questionId });
  if (error) throw error;
  return data === true;
}

export async function startStudyMockExam(): Promise<ScheduledMockExam> {
  const { data, error } = await supabase.rpc('start_study_mock_exam');
  if (error) throw error;
  return data as ScheduledMockExam;
}

export async function completeStudyMockExam(examId: string, answers: Record<string, string>): Promise<GradedMockExam> {
  const { data, error } = await supabase.rpc('complete_study_mock_exam', { target_exam: examId, submitted_answers: answers });
  if (error) throw error;
  return data as GradedMockExam;
}

export async function getStudyGoalStatus(): Promise<StudyGoalStatus | null> {
  const { data, error } = await supabase.rpc('get_study_goal_status');
  if (error) throw error;
  return data as StudyGoalStatus | null;
}
