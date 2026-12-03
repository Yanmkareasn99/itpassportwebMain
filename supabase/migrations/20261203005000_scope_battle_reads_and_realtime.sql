BEGIN;

-- DELETE events skip RLS in Supabase Realtime. Give each signal an unrelated
-- primary key so its delete event cannot identify a private match.
ALTER TABLE public.battle_round_signals
  ADD COLUMN signal_id uuid NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN legacy_creator_id uuid,
  DROP CONSTRAINT battle_round_signals_pkey,
  DROP CONSTRAINT battle_round_signals_match_id_fkey,
  ADD PRIMARY KEY (signal_id),
  ADD UNIQUE (match_id),
  ADD FOREIGN KEY (match_id) REFERENCES public.battle_rooms(id) ON DELETE CASCADE;
ALTER TABLE public.battle_round_signals REPLICA IDENTITY DEFAULT;

CREATE OR REPLACE FUNCTION public.can_view_battle_round_signal(target_match_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.battle_rooms
    WHERE id = target_match_id AND auth.uid() IN (creator_id, opponent_id));
$$;

CREATE FUNCTION battle_v3.signal_legacy_battle_change()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  INSERT INTO public.battle_round_signals (match_id, legacy_creator_id) VALUES (NEW.id, NEW.creator_id)
  ON CONFLICT (match_id) DO UPDATE SET revision = public.battle_round_signals.revision + 1,
    legacy_creator_id = EXCLUDED.legacy_creator_id;
  RETURN NEW;
END;
$$;

INSERT INTO public.battle_round_signals (match_id, legacy_creator_id)
SELECT id, creator_id FROM public.battle_rooms WHERE v3_mode IS NULL AND status IN ('waiting', 'active')
ON CONFLICT (match_id) DO NOTHING;

CREATE TRIGGER signal_legacy_battle_change AFTER INSERT OR UPDATE ON public.battle_rooms
  FOR EACH ROW WHEN (NEW.v3_mode IS NULL)
  EXECUTE FUNCTION battle_v3.signal_legacy_battle_change();

DO $publication$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'battle_rooms') THEN
    ALTER PUBLICATION supabase_realtime DROP TABLE public.battle_rooms;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'battle_answers') THEN
    ALTER PUBLICATION supabase_realtime DROP TABLE public.battle_answers;
  END IF;
END;
$publication$;

CREATE INDEX battle_history_creator_idx ON public.battle_rooms (creator_id, completed_at DESC, id)
  WHERE completed_at IS NOT NULL;
CREATE INDEX battle_history_opponent_idx ON public.battle_rooms (opponent_id, completed_at DESC, id)
  WHERE completed_at IS NOT NULL;
CREATE INDEX ranked_leaderboard_idx ON battle_v3.player_ratings (rating DESC, user_id)
  WHERE placement_matches_completed = 5;

CREATE FUNCTION public.get_ranked_leaderboard(page_size integer DEFAULT 50, page_offset integer DEFAULT 0)
RETURNS TABLE (ranking_position bigint, user_id uuid, name text, avatar_url text, rating integer, wins integer, matches_played integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT row_number() OVER (ORDER BY player.rating DESC, player.user_id), player.user_id,
    profile.name, profile.avatar_url, player.rating, player.wins, player.matches_played
  FROM battle_v3.player_ratings AS player JOIN public.profiles AS profile ON profile.id = player.user_id
  WHERE auth.uid() IS NOT NULL AND player.placement_matches_completed = 5
  ORDER BY player.rating DESC, player.user_id
  LIMIT least(greatest(coalesce(page_size, 50), 1), 100) OFFSET greatest(coalesce(page_offset, 0), 0);
$$;

CREATE FUNCTION public.get_battle_history(
  mode_filter text DEFAULT NULL, page_size integer DEFAULT 20, page_offset integer DEFAULT 0
)
RETURNS TABLE (match_id uuid, mode text, state text, played_at timestamptz, opponent_name text,
  player_score integer, opponent_score integer, outcome text, rating_delta integer, coin_delta integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH participant_rooms AS (
    SELECT room.*, auth.uid() = room.creator_id AS is_creator
    FROM public.battle_rooms AS room
    WHERE (room.creator_id = auth.uid() OR room.opponent_id = auth.uid())
      AND room.completed_at IS NOT NULL
      AND (room.v3_state IN ('completed', 'forfeited', 'cancelled', 'expired')
        OR (room.v3_mode IS NULL AND room.status = 'completed' AND room.started_at IS NOT NULL))
      AND (mode_filter IS NULL OR mode_filter = coalesce(room.v3_mode::text, 'legacy'))
  ), entries AS (
    SELECT room.id, coalesce(room.v3_mode::text, 'legacy') AS battle_mode,
      coalesce(room.v3_state::text, room.status) AS battle_state,
      room.completed_at, profile.name, CASE WHEN room.is_creator THEN room.creator_score ELSE room.opponent_score END AS own_score,
      CASE WHEN room.is_creator THEN room.opponent_score ELSE room.creator_score END AS rival_score,
      coalesce(history.outcome::text, CASE
        WHEN room.v3_state IN ('cancelled', 'expired') THEN NULL
        WHEN room.winner_id = auth.uid() THEN 'win'
        WHEN room.winner_id IS NOT NULL THEN 'loss'
        ELSE 'draw'
      END) AS battle_outcome, history.rating_delta, escrow.net_change
    FROM participant_rooms AS room
    LEFT JOIN public.profiles AS profile ON profile.id = CASE WHEN room.is_creator THEN room.opponent_id ELSE room.creator_id END
    LEFT JOIN battle_v3.rating_history AS history ON history.match_id = room.id AND history.user_id = auth.uid()
    LEFT JOIN battle_v3.battle_escrow AS escrow ON escrow.match_id = room.id AND escrow.user_id = auth.uid()
    UNION ALL
    SELECT history.match_id, 'ranked', CASE WHEN history.outcome IN ('forfeit_win', 'forfeit_loss') THEN 'forfeited' ELSE 'completed' END,
      history.created_at, profile.name, NULL, NULL, history.outcome::text, history.rating_delta, NULL
    FROM battle_v3.rating_history AS history
    LEFT JOIN public.profiles AS profile ON profile.id = history.opponent_id
    WHERE history.user_id = auth.uid() AND (mode_filter IS NULL OR mode_filter = 'ranked')
      AND NOT EXISTS (SELECT 1 FROM public.battle_rooms AS room WHERE room.id = history.match_id)
  )
  SELECT id, battle_mode, battle_state, completed_at, name, own_score, rival_score, battle_outcome, rating_delta, net_change
  FROM entries ORDER BY completed_at DESC, id
  LIMIT least(greatest(coalesce(page_size, 20), 1), 100) OFFSET greatest(coalesce(page_offset, 0), 0);
$$;

REVOKE EXECUTE ON FUNCTION battle_v3.signal_legacy_battle_change(), public.can_view_battle_round_signal(uuid),
  public.get_ranked_leaderboard(integer, integer), public.get_battle_history(text, integer, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.can_view_battle_round_signal(uuid), public.get_ranked_leaderboard(integer, integer),
  public.get_battle_history(text, integer, integer) TO authenticated;

COMMIT;
