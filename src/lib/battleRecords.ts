import { languageLocales, type Language } from '../i18n';
import { supabase } from './supabase';

export const BATTLE_RECORDS_PAGE_SIZE = 10;
export const battleHistoryModes = ['ranked', 'private', 'legacy'] as const;
export const battleHistoryResults = ['win', 'loss', 'draw', 'cancelled'] as const;

export type BattleHistoryMode = (typeof battleHistoryModes)[number];
export type BattleHistoryResult = (typeof battleHistoryResults)[number];

export interface RankedLeaderboardRow {
  ranking_position: number;
  user_id: string;
  name: string;
  avatar_url: string | null;
  rating: number;
  wins: number;
  matches_played: number;
}

export interface RankedPlayerProfile {
  rating: number;
  highest_rating: number;
  highest_placed_rating: number | null;
  placement_matches_completed: number;
  ranking_position: number | null;
  wins: number;
  losses: number;
  draws: number;
  matches_played: number;
  current_win_streak: number;
  longest_win_streak: number;
  net_ranked_coins: number;
}

export interface BattleHistoryRow {
  match_id: string;
  mode: BattleHistoryMode;
  state: 'completed' | 'forfeited' | 'cancelled' | 'expired';
  played_at: string | null;
  opponent_name: string | null;
  player_score: number | null;
  opponent_score: number | null;
  outcome: 'win' | 'loss' | 'draw' | 'forfeit_win' | 'forfeit_loss' | null;
  rating_delta: number | null;
  coin_delta: number | null;
}

export function formatBattleWinRate(language: Language, wins: number, matchesPlayed: number) {
  return (matchesPlayed ? wins / matchesPlayed : 0).toLocaleString(languageLocales[language], {
    style: 'percent', maximumFractionDigits: 1,
  });
}

export async function getRankedLeaderboardPage(page: number) {
  const { data, error } = await supabase.rpc('get_ranked_leaderboard', {
    page_size: BATTLE_RECORDS_PAGE_SIZE + 1,
    page_offset: page * BATTLE_RECORDS_PAGE_SIZE,
  });
  if (error) throw error;
  return (data ?? []) as RankedLeaderboardRow[];
}

export async function getRankedPlayerProfile() {
  const { data, error } = await supabase.rpc('get_ranked_player_profile').maybeSingle<RankedPlayerProfile>();
  if (error) throw error;
  return data;
}

export async function getBattleHistoryPage(page: number, mode: BattleHistoryMode | '', outcome: BattleHistoryResult | '') {
  const { data, error } = await supabase.rpc('get_battle_history', {
    mode_filter: mode || null,
    outcome_filter: outcome || null,
    page_size: BATTLE_RECORDS_PAGE_SIZE + 1,
    page_offset: page * BATTLE_RECORDS_PAGE_SIZE,
  });
  if (error) throw error;
  return (data ?? []) as BattleHistoryRow[];
}
