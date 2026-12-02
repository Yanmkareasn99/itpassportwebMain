import type { BattleRoomState } from '../types';
import { supabase } from './supabase';

export const MAX_RANKED_BASE_WAGER = 1_073_741_823;

export interface RankedOfferPlayer {
  name: string | null;
  avatar_url: string | null;
  rating: number;
  placements: number;
}

interface RankedOfferChange {
  rp: number;
  mc: number;
}

export interface RankedMatchOffer {
  match_id: string;
  state: BattleRoomState;
  server_time: string;
  expires_at: string;
  cancellation_reason: 'offer_changed' | 'declined' | 'admissions_closed' | 'search_cancelled' | null;
  reduced: boolean;
  you_accepted: boolean;
  opponent_accepted: boolean;
  player: RankedOfferPlayer;
  opponent: RankedOfferPlayer;
  win: RankedOfferChange;
  loss: RankedOfferChange;
  draw: RankedOfferChange;
  net_mc: number | null;
  net_rp: number | null;
  outcome: 'win' | 'loss' | 'draw' | null;
}

export async function getRankedMatchOffer(matchId?: string): Promise<RankedMatchOffer | null> {
  const { data, error } = await supabase.rpc('get_ranked_match_offer', matchId ? { target_room_id: matchId } : undefined);
  if (error) throw error;
  return data as RankedMatchOffer | null;
}

export async function respondToRankedOffer(matchId: string, accept: boolean): Promise<RankedMatchOffer> {
  const { data, error } = await supabase.rpc('respond_to_ranked_offer', {
    target_room_id: matchId,
    accept_offer: accept,
  });
  if (error) throw error;
  return data as RankedMatchOffer;
}
