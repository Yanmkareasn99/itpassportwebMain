import type { Language } from '../i18n';
import type { BattleRoomState, OnlineBattleMode } from '../types';
import type { ChoiceMediaData, QuestionMediaData } from './questionImages';
import { supabase } from './supabase';

interface OnlineBattleQuestion extends QuestionMediaData {
  id: string;
  choices: (ChoiceMediaData & { id: string })[];
}

export interface BattleParticipant {
  avatar_url: string | null;
  rating: number;
  placements: number;
}

export interface OnlineBattleSummary {
  duration_seconds: number;
  correct: number;
  incorrect: number;
  unanswered: number;
  rp_before: number | null;
  rp_after: number | null;
  placements_before: number | null;
  placements_after: number | null;
  mc_before: number | null;
  mc_after: number | null;
}

export interface BattleReviewRound {
  round_number: number;
  question: Omit<OnlineBattleQuestion, 'choices'> & {
    choices: (ChoiceMediaData & { id: string; is_correct: boolean })[];
  };
  player_choice_id: string | null;
  opponent_choice_id: string | null;
  explanation: string | null;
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
  player?: BattleParticipant | null;
  opponent?: BattleParticipant | null;
  summary?: OnlineBattleSummary | null;
  player_score: number;
  opponent_score: number;
  outcome: 'win' | 'loss' | 'draw' | null;
  net_rp: number | null;
  net_mc: number | null;
  you_reconnect_by: string | null;
  opponent_reconnect_by: string | null;
  termination_reason: 'surrender' | 'prestart_cancelled' | 'disconnect_forfeit' | 'both_disconnected' | 'server_failure' | null;
}

export function getOnlineBattleReview(matchId: string, language: Language) {
  return onlineBattleRequest<BattleReviewRound[]>('get_online_battle_review', {
    target_match_id: matchId, display_language: language,
  });
}

export type RoundAnswerError = 'alreadyAnswered' | 'deadlinePassed' | 'roundClosed' | 'questionUnavailable' | 'choiceUnavailable' | 'reconnectExpired';

export function isOnlineBattleInProgress(state: BattleRoomState) {
  return state === 'countdown' || state === 'active' || state === 'round_results';
}

async function onlineBattleRequest<T>(name: string, args?: Record<string, unknown>) {
  const abort = new AbortController();
  const timeout = window.setTimeout(() => abort.abort(), 8000);
  try {
    const { data, error } = await supabase.rpc(name, args).abortSignal(abort.signal);
    if (error) throw error;
    return data as T;
  } finally {
    window.clearTimeout(timeout);
  }
}

export function getActiveOnlineBattle() {
  return onlineBattleRequest<{ match_id: string; mode: OnlineBattleMode } | null>('get_active_online_battle');
}

export function getOnlineBattleRound(matchId: string, language: Language) {
  return onlineBattleRequest<OnlineBattleRound>('get_online_battle_round', {
    target_match_id: matchId, display_language: language,
  });
}

export function submitOnlineRoundAnswer(matchId: string, questionId: string, choiceId: string, language: Language) {
  return onlineBattleRequest<{ error: RoundAnswerError | null; battle: OnlineBattleRound }>(
    'submit_online_battle_round_answer', {
      target_match_id: matchId, target_question: questionId, selected_choice: choiceId, display_language: language,
    },
  );
}

export function surrenderOnlineBattle(matchId: string, allowForfeit: boolean, language: Language) {
  return onlineBattleRequest<{ error: 'battleStarted' | null; battle: OnlineBattleRound }>(
    'surrender_online_battle', {
      target_match_id: matchId, allow_forfeit: allowForfeit, display_language: language,
    },
  );
}
