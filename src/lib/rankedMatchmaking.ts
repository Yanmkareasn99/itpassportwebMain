import type { RankedMatchOffer } from './rankedOffers';
import { supabase } from './supabase';

interface RankedSearch {
  status: 'searching';
  search_id: string;
  rating: number;
  placements: number;
  elapsed_seconds: number;
  rating_range: number;
  heartbeat_seconds: number;
}

interface RankedMatch {
  status: 'offer' | 'active';
  search_id: string | null;
  heartbeat_seconds: number;
  offer: RankedMatchOffer;
}

export type RankedMatchmakingStatus = RankedSearch | RankedMatch
  | { status: 'cooldown'; seconds_left: number }
  | { status: 'idle' | 'unavailable' | 'busy' };

async function matchmakingRequest(
  name: 'get_ranked_matchmaking' | 'find_ranked_match' | 'cancel_ranked_matchmaking',
  searchId?: string,
) {
  const { data, error } = await supabase.rpc(name, searchId ? { search_id: searchId } : undefined);
  if (error) throw error;
  return data as RankedMatchmakingStatus;
}

export const getRankedMatchmaking = () => matchmakingRequest('get_ranked_matchmaking');
export const findRankedMatch = (searchId?: string) => matchmakingRequest('find_ranked_match', searchId);
export const cancelRankedMatchmaking = (searchId: string) => matchmakingRequest('cancel_ranked_matchmaking', searchId);
