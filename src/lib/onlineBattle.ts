import type { Language } from '../i18n';
import type { BattleRoomState, OnlineBattleMode } from '../types';
import type { ChoiceMediaData, QuestionMediaData } from './questionImages';
import { supabase } from './supabase';

interface OnlineBattleQuestion extends QuestionMediaData {
  id: string;
  choices: (ChoiceMediaData & { id: string })[];
}

export interface OnlineBattleRound {
  match_id: string;
  mode: OnlineBattleMode;
  state: Extract<BattleRoomState, 'countdown' | 'active' | 'round_results' | 'completed' | 'cancelled' | 'forfeited' | 'expired'>;
  server_time: string;
  revision: number;
  round_number: number;
  question_count: number;
  round_seconds: number;
  starts_at: string | null;
  phase_ends_at: string | null;
  question: OnlineBattleQuestion | null;
  your_choice_id: string | null;
  opponent_submitted: boolean;
  round_result: {
    opponent_choice_id: string | null;
    correct_choice_ids: string[];
    explanation: string | null;
  } | null;
  player_name: string | null;
  opponent_name: string | null;
  player_score: number;
  opponent_score: number;
  outcome: 'win' | 'loss' | 'draw' | null;
  net_rp: number | null;
  net_mc: number | null;
}

export type RoundAnswerError = 'alreadyAnswered' | 'deadlinePassed' | 'roundClosed' | 'questionUnavailable' | 'choiceUnavailable';

export function isOnlineBattleInProgress(state: BattleRoomState) {
  return state === 'countdown' || state === 'active' || state === 'round_results';
}

export async function getOnlineBattleRound(matchId: string, language: Language) {
  const { data, error } = await supabase.rpc('get_online_battle_round', {
    target_match_id: matchId, display_language: language,
  });
  if (error) throw error;
  return data as OnlineBattleRound;
}

export async function submitOnlineRoundAnswer(matchId: string, questionId: string, choiceId: string, language: Language) {
  const { data, error } = await supabase.rpc('submit_online_battle_round_answer', {
    target_match_id: matchId, target_question: questionId, selected_choice: choiceId, display_language: language,
  });
  if (error) throw error;
  return data as { error: RoundAnswerError | null; battle: OnlineBattleRound };
}
