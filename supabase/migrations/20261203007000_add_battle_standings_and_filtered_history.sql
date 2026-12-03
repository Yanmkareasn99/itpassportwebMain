BEGIN;

-- Retain a surviving player's settled coin result when a deleted host's room
-- and escrow have cascaded away. Only use this fallback for a saved rated result.
CREATE FUNCTION battle_v3.ranked_ledger_delta(target_match uuid, player uuid)
RETURNS bigint LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT sum(delta) FROM public.point_ledger
  WHERE user_id = player AND metadata->>'match_id' = target_match::text
    AND reason IN ('ranked_wager_lock', 'ranked_wager_refund', 'ranked_wager_win');
$$;

CREATE FUNCTION public.get_ranked_player_profile()
RETURNS TABLE (rating integer, highest_rating integer, highest_placed_rating integer, placement_matches_completed integer,
  ranking_position bigint, wins integer, losses integer, draws integer, matches_played integer,
  current_win_streak integer, longest_win_streak integer, net_ranked_coins bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH player AS (
    SELECT * FROM battle_v3.player_ratings WHERE user_id = auth.uid()
  ), rated_results AS (
    SELECT history.match_id, history.rating_after,
      count(*) FILTER (WHERE history.outcome IN ('win', 'loss', 'draw'))
        OVER (ORDER BY history.created_at, history.match_id) AS placements
    FROM battle_v3.rating_history AS history JOIN player USING (user_id)
  )
  SELECT player.rating, player.highest_rating,
    CASE WHEN player.placement_matches_completed = 5 THEN greatest(player.rating, aggregates.highest_placed_rating) END,
    player.placement_matches_completed,
    CASE WHEN player.placement_matches_completed = 5 AND EXISTS (SELECT 1 FROM public.profiles WHERE id = player.user_id)
      THEN 1 + (SELECT count(*) FROM battle_v3.player_ratings AS rival JOIN public.profiles AS profile ON profile.id = rival.user_id
        WHERE rival.placement_matches_completed = 5 AND (rival.rating > player.rating
          OR (rival.rating = player.rating AND rival.user_id < player.user_id))) END,
    player.wins, player.losses, player.draws, player.matches_played, player.current_win_streak, player.longest_win_streak,
    coalesce(aggregates.net_coins, 0)::bigint
  FROM player
  CROSS JOIN LATERAL (
    SELECT max(result.rating_after) FILTER (WHERE result.placements >= 5) AS highest_placed_rating,
      sum(CASE WHEN hold.match_id IS NULL THEN battle_v3.ranked_ledger_delta(result.match_id, player.user_id)
        ELSE hold.net_change END) AS net_coins
    FROM rated_results AS result
    LEFT JOIN battle_v3.battle_escrow AS hold ON hold.match_id = result.match_id AND hold.user_id = player.user_id
  ) AS aggregates;
$$;

-- Older host reservations had no room reference. Only attribute a credit or
-- debit to a legacy history entry when the caller's debit names that room.
CREATE FUNCTION battle_v3.legacy_history_coin_delta(room public.battle_rooms, player uuid)
RETURNS bigint LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT CASE WHEN room.wager_points = 0 THEN 0 ELSE (
    SELECT sum(ledger.delta)
    FROM public.point_ledger AS ledger
    WHERE ledger.user_id = player AND ledger.metadata->>'room_id' = room.id::text
      AND (ledger.reason = 'battle_wager_lock' OR
        ledger.reason IN ('battle_win_payout', 'battle_draw_refund', 'battle_cancel_refund', 'battle_expired_refund', 'battle_abandoned_refund'))
    HAVING count(*) FILTER (WHERE ledger.reason = 'battle_wager_lock' AND ledger.delta = -room.wager_points) = 1
      AND EXISTS (SELECT 1 FROM public.point_ledger AS credit WHERE credit.metadata->>'room_id' = room.id::text
        AND credit.reason IN ('battle_win_payout', 'battle_draw_refund', 'battle_cancel_refund', 'battle_expired_refund', 'battle_abandoned_refund'))
  ) END;
$$;

CREATE FUNCTION public.get_battle_history(mode_filter text, page_size integer, page_offset integer, outcome_filter text)
RETURNS TABLE (match_id uuid, mode text, state text, played_at timestamptz, opponent_name text,
  player_score integer, opponent_score integer, outcome text, rating_delta integer, coin_delta bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH participant_rooms AS (
    SELECT room AS room_row, room.id, room.winner_id, room.creator_id, room.opponent_id,
      room.creator_score, room.opponent_score, auth.uid() = room.creator_id AS is_creator,
      coalesce(room.completed_at, room.started_at, room.created_at) AS result_at,
      coalesce(room.v3_mode::text, 'legacy') AS battle_mode,
      coalesce(room.v3_state::text, CASE WHEN room.started_at IS NULL AND room.opponent_id IS NULL AND room.winner_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM public.battle_answers WHERE room_id = room.id) THEN 'cancelled' ELSE 'completed' END) AS battle_state
    FROM public.battle_rooms AS room
    WHERE auth.uid() IN (room.creator_id, room.opponent_id)
      AND (room.v3_state IN ('completed', 'forfeited', 'cancelled', 'expired') OR (room.v3_mode IS NULL AND room.status = 'completed'))
      AND (mode_filter IS NULL OR mode_filter = coalesce(room.v3_mode::text, 'legacy'))
  ), entries AS (
    SELECT room.id, room.battle_mode, room.battle_state, room.result_at, profile.name,
      CASE WHEN room.battle_state IN ('completed', 'forfeited')
        THEN CASE WHEN room.is_creator THEN room.creator_score ELSE room.opponent_score END END AS own_score,
      CASE WHEN room.battle_state IN ('completed', 'forfeited')
        THEN CASE WHEN room.is_creator THEN room.opponent_score ELSE room.creator_score END END AS rival_score,
      coalesce(history.outcome::text, CASE
        WHEN room.battle_state IN ('cancelled', 'expired') THEN NULL
        WHEN room.winner_id = auth.uid() THEN 'win'
        WHEN room.winner_id IS NOT NULL THEN 'loss'
        WHEN room.opponent_id IS NOT NULL AND room.creator_id IS NOT NULL THEN 'draw'
      END) AS battle_outcome,
      history.rating_delta, hold.net_change::bigint AS ranked_coin_delta, hold.match_id IS NOT NULL AS has_escrow,
      room.room_row AS room_row
    FROM participant_rooms AS room
    LEFT JOIN public.profiles AS profile ON profile.id = CASE WHEN room.is_creator THEN room.opponent_id ELSE room.creator_id END
    LEFT JOIN battle_v3.rating_history AS history ON room.battle_mode = 'ranked'
      AND history.match_id = room.id AND history.user_id = auth.uid()
    LEFT JOIN battle_v3.battle_escrow AS hold ON room.battle_mode = 'ranked'
      AND hold.match_id = room.id AND hold.user_id = auth.uid()
    UNION ALL
    SELECT history.match_id, 'ranked', CASE WHEN history.outcome IN ('forfeit_win', 'forfeit_loss') THEN 'forfeited' ELSE 'completed' END,
      history.created_at, profile.name, NULL, NULL, history.outcome::text, history.rating_delta,
      NULL, false, NULL::public.battle_rooms
    FROM battle_v3.rating_history AS history
    LEFT JOIN public.profiles AS profile ON profile.id = history.opponent_id
    WHERE history.user_id = auth.uid() AND (mode_filter IS NULL OR mode_filter = 'ranked')
      AND NOT EXISTS (SELECT 1 FROM public.battle_rooms AS room WHERE room.id = history.match_id)
  ), page AS (
    SELECT * FROM entries
    WHERE outcome_filter IS NULL OR CASE
      WHEN battle_state IN ('cancelled', 'expired') THEN 'cancelled'
      WHEN battle_outcome = 'forfeit_win' THEN 'win'
      WHEN battle_outcome = 'forfeit_loss' THEN 'loss'
      ELSE battle_outcome END = outcome_filter
    ORDER BY result_at DESC NULLS LAST, id
    LIMIT least(greatest(coalesce(page_size, 20), 1), 100) OFFSET greatest(coalesce(page_offset, 0), 0)
  )
  SELECT id, battle_mode, battle_state, result_at, name, own_score, rival_score, battle_outcome, rating_delta,
    CASE WHEN battle_mode = 'legacy' THEN battle_v3.legacy_history_coin_delta(room_row, auth.uid())
      WHEN battle_mode = 'ranked' AND rating_delta IS NOT NULL AND NOT has_escrow THEN battle_v3.ranked_ledger_delta(id, auth.uid())
      ELSE ranked_coin_delta END
  FROM page ORDER BY result_at DESC NULLS LAST, id;
$$;

-- Keep the Phase 11 default arguments and result types for earlier clients.
CREATE OR REPLACE FUNCTION public.get_battle_history(
  mode_filter text DEFAULT NULL, page_size integer DEFAULT 20, page_offset integer DEFAULT 0
)
RETURNS TABLE (match_id uuid, mode text, state text, played_at timestamptz, opponent_name text,
  player_score integer, opponent_score integer, outcome text, rating_delta integer, coin_delta integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT entry.match_id, entry.mode, entry.state, entry.played_at, entry.opponent_name,
    entry.player_score, entry.opponent_score, entry.outcome, entry.rating_delta,
    CASE WHEN entry.mode = 'ranked' THEN entry.coin_delta::integer END
  FROM public.get_battle_history(mode_filter, page_size, page_offset, NULL) AS entry;
$$;

REVOKE EXECUTE ON FUNCTION battle_v3.ranked_ledger_delta(uuid, uuid),
  battle_v3.legacy_history_coin_delta(public.battle_rooms, uuid),
  public.get_ranked_player_profile(), public.get_battle_history(text, integer, integer, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_ranked_player_profile(), public.get_battle_history(text, integer, integer, text)
  TO authenticated;

COMMIT;
