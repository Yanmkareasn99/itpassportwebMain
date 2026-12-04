BEGIN;

ALTER TABLE battle_v3.settings ADD COLUMN elo_k_factor integer NOT NULL DEFAULT 32 CHECK (elo_k_factor > 0);

CREATE TABLE battle_v3.ranked_match_slots (
  user_id uuid PRIMARY KEY REFERENCES battle_v3.player_ratings(user_id) ON DELETE CASCADE,
  match_id uuid NOT NULL REFERENCES public.battle_rooms(id) ON DELETE CASCADE
);

CREATE INDEX ranked_match_slots_match_id_idx ON battle_v3.ranked_match_slots (match_id);

CREATE TABLE battle_v3.ranked_rating_snapshots (
  match_id uuid PRIMARY KEY REFERENCES public.battle_rooms(id) ON DELETE CASCADE,
  creator_id uuid NOT NULL,
  opponent_id uuid NOT NULL CHECK (opponent_id <> creator_id),
  creator_rating integer NOT NULL,
  opponent_rating integer NOT NULL,
  k_factor integer NOT NULL CHECK (k_factor > 0),
  creator_expected numeric NOT NULL CHECK (creator_expected BETWEEN 0 AND 1),
  opponent_expected numeric NOT NULL CHECK (opponent_expected = 1 - creator_expected),
  algorithm_version integer NOT NULL CHECK (algorithm_version > 0),
  creator_delta_if_win integer NOT NULL,
  creator_delta_if_draw integer NOT NULL,
  creator_delta_if_loss integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TYPE battle_v3.rating_outcome AS ENUM ('win', 'loss', 'draw', 'forfeit_win', 'forfeit_loss');

CREATE TABLE battle_v3.rating_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Preserve the match identifier in a survivor's history if the room is deleted with its host.
  match_id uuid NOT NULL,
  user_id uuid NOT NULL REFERENCES battle_v3.player_ratings(user_id) ON DELETE CASCADE,
  opponent_id uuid REFERENCES battle_v3.player_ratings(user_id) ON DELETE SET NULL,
  rating_before integer NOT NULL,
  rating_after integer NOT NULL,
  rating_delta integer NOT NULL CHECK (rating_after::bigint = rating_before::bigint + rating_delta),
  outcome battle_v3.rating_outcome NOT NULL,
  algorithm_version integer NOT NULL CHECK (algorithm_version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (match_id, user_id)
);

CREATE INDEX rating_history_user_created_idx ON battle_v3.rating_history (user_id, created_at DESC);
CREATE INDEX rating_history_opponent_idx ON battle_v3.rating_history (opponent_id);

ALTER TABLE battle_v3.ranked_match_slots ENABLE ROW LEVEL SECURITY;
ALTER TABLE battle_v3.ranked_rating_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE battle_v3.rating_history ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE battle_v3.ranked_match_slots, battle_v3.ranked_rating_snapshots, battle_v3.rating_history
  FROM PUBLIC, anon, authenticated;

CREATE FUNCTION battle_v3.project_elo(rating_a integer, rating_b integer, k_factor integer)
RETURNS TABLE (
  expected_a numeric,
  expected_b numeric,
  delta_a_if_win integer,
  delta_a_if_draw integer,
  delta_a_if_loss integer
)
LANGUAGE plpgsql
IMMUTABLE STRICT
SET search_path = ''
AS $$
DECLARE
  weaker_weight numeric := power(10::numeric, -abs(rating_b::bigint - rating_a::bigint)::numeric / 400);
  small_change numeric := k_factor * weaker_weight / (1 + weaker_weight);
  stronger_win integer;
  weaker_win integer;
  draw_transfer integer;
BEGIN
  IF k_factor <= 0 THEN
    RAISE EXCEPTION 'Elo K-factor must be positive' USING ERRCODE = '22023';
  END IF;

  -- Equivalent to rounding K times (actual - expected) to the nearest integer, with ties
  -- away from zero. Work from the smaller probability to retain precision in lopsided games.
  stronger_win := round(small_change)::integer;
  weaker_win := k_factor - ceil(small_change - 0.5)::integer;
  draw_transfer := CASE WHEN k_factor % 2 = 0 THEN
    k_factor / 2 - ceil(small_change - 0.5)::integer
  ELSE
    -- For odd K, every finite nonzero gap approaches the half-integer from below.
    k_factor / 2 + 1 - greatest(1, ceil(small_change)::integer)
  END;

  IF rating_a >= rating_b THEN
    expected_a := 1 / (1 + weaker_weight);
    delta_a_if_win := stronger_win;
    delta_a_if_draw := -draw_transfer;
    delta_a_if_loss := -weaker_win;
  ELSE
    expected_a := weaker_weight / (1 + weaker_weight);
    delta_a_if_win := weaker_win;
    delta_a_if_draw := draw_transfer;
    delta_a_if_loss := -stronger_win;
  END IF;

  expected_b := 1 - expected_a;
  RETURN NEXT;
END;
$$;

-- Offer creation and settlement must lock ratings in the same order.
CREATE FUNCTION battle_v3.lock_ranked_ratings(creator uuid, opponent uuid)
RETURNS void
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  participant_count integer;
BEGIN
  PERFORM 1 FROM battle_v3.player_ratings
  WHERE user_id IN (creator, opponent)
  ORDER BY user_id FOR UPDATE;

  GET DIAGNOSTICS participant_count = ROW_COUNT;
  IF participant_count <> 2 THEN
    RAISE EXCEPTION 'Two player ratings are required' USING ERRCODE = '23514';
  END IF;
END;
$$;

CREATE FUNCTION battle_v3.capture_ranked_ratings()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM battle_v3.lock_ranked_ratings(NEW.creator_id, NEW.opponent_id);

  INSERT INTO battle_v3.ranked_match_slots (user_id, match_id)
  VALUES (NEW.creator_id, NEW.id), (NEW.opponent_id, NEW.id);

  INSERT INTO battle_v3.ranked_rating_snapshots (
    match_id, creator_id, opponent_id, creator_rating, opponent_rating, k_factor, algorithm_version,
    creator_expected, opponent_expected, creator_delta_if_win, creator_delta_if_draw, creator_delta_if_loss
  )
  SELECT NEW.id, creator.user_id, opponent.user_id, creator.rating, opponent.rating, settings.elo_k_factor, 1,
         projection.expected_a, projection.expected_b, projection.delta_a_if_win, projection.delta_a_if_draw, projection.delta_a_if_loss
  FROM battle_v3.player_ratings AS creator
  CROSS JOIN battle_v3.player_ratings AS opponent
  CROSS JOIN battle_v3.settings AS settings
  CROSS JOIN LATERAL battle_v3.project_elo(creator.rating, opponent.rating, settings.elo_k_factor) AS projection
  WHERE creator.user_id = NEW.creator_id AND opponent.user_id = NEW.opponent_id AND settings.singleton;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Elo settings are unavailable' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION battle_v3.finalize_ranked_ratings()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  snapshot battle_v3.ranked_rating_snapshots;
  computed_winner uuid;
  creator_delta integer;
  creator_outcome battle_v3.rating_outcome;
  opponent_outcome battle_v3.rating_outcome;
  win_outcome battle_v3.rating_outcome := CASE WHEN NEW.v3_state = 'forfeited' THEN 'forfeit_win' ELSE 'win' END;
  loss_outcome battle_v3.rating_outcome := CASE WHEN NEW.v3_state = 'forfeited' THEN 'forfeit_loss' ELSE 'loss' END;
  settlement_count integer;
BEGIN
  IF NEW.v3_state IN ('completed', 'forfeited') THEN
    SELECT * INTO snapshot FROM battle_v3.ranked_rating_snapshots WHERE match_id = NEW.id;
    IF NOT FOUND OR snapshot.creator_id IS DISTINCT FROM NEW.creator_id
      OR snapshot.opponent_id IS DISTINCT FROM NEW.opponent_id THEN
      RAISE EXCEPTION 'Ranked match does not match its rating snapshot' USING ERRCODE = '55000';
    END IF;

    IF NEW.v3_state = 'completed' THEN
      IF NEW.creator_score IS NULL OR NEW.opponent_score IS NULL OR NEW.creator_score < 0 OR NEW.opponent_score < 0 THEN
        RAISE EXCEPTION 'Ranked match scores are invalid' USING ERRCODE = '23514';
      END IF;

      computed_winner := CASE
        WHEN NEW.creator_score > NEW.opponent_score THEN NEW.creator_id
        WHEN NEW.opponent_score > NEW.creator_score THEN NEW.opponent_id
        ELSE NULL
      END;
      IF NEW.winner_id IS DISTINCT FROM computed_winner THEN
        RAISE EXCEPTION 'Ranked match winner does not match the scores' USING ERRCODE = '23514';
      END IF;
    END IF;

    IF NEW.winner_id IS NULL THEN
      creator_delta := snapshot.creator_delta_if_draw;
      creator_outcome := 'draw';
      opponent_outcome := 'draw';
    ELSIF NEW.winner_id = NEW.creator_id THEN
      creator_delta := snapshot.creator_delta_if_win;
      creator_outcome := win_outcome;
      opponent_outcome := loss_outcome;
    ELSE
      creator_delta := snapshot.creator_delta_if_loss;
      creator_outcome := loss_outcome;
      opponent_outcome := win_outcome;
    END IF;

    PERFORM battle_v3.lock_ranked_ratings(NEW.creator_id, NEW.opponent_id);

    WITH outcomes (user_id, opponent_id, delta, outcome) AS (
      VALUES (NEW.creator_id, NEW.opponent_id, creator_delta, creator_outcome),
             (NEW.opponent_id, NEW.creator_id, -creator_delta, opponent_outcome)
    ), changes AS (
      SELECT outcomes.*,
             (outcome IN ('win', 'forfeit_win'))::integer AS won,
             (outcome IN ('loss', 'forfeit_loss'))::integer AS lost
      FROM outcomes
    ), updated AS (
      UPDATE battle_v3.player_ratings AS player
      SET rating = player.rating + change.delta,
          highest_rating = greatest(player.highest_rating, player.rating + change.delta),
          wins = player.wins + change.won,
          losses = player.losses + change.lost,
          draws = player.draws + (change.outcome = 'draw')::integer,
          matches_played = player.matches_played + 1,
          placement_matches_completed = least(5, player.placement_matches_completed + (NEW.v3_state = 'completed')::integer),
          current_win_streak = (player.current_win_streak + 1) * change.won,
          longest_win_streak = greatest(player.longest_win_streak, (player.current_win_streak + 1) * change.won),
          last_ranked_match_at = NEW.completed_at,
          updated_at = NEW.completed_at
      FROM changes AS change
      WHERE player.user_id = change.user_id
      RETURNING player.user_id, change.opponent_id, player.rating, change.delta, change.outcome
    )
    INSERT INTO battle_v3.rating_history (
      match_id, user_id, opponent_id, rating_before, rating_after, rating_delta, outcome, algorithm_version, created_at
    )
    SELECT NEW.id, user_id, opponent_id, rating - delta, rating, delta, outcome, snapshot.algorithm_version, NEW.completed_at
    FROM updated;

    GET DIAGNOSTICS settlement_count = ROW_COUNT;
    IF settlement_count <> 2 THEN
      RAISE EXCEPTION 'Ranked settlement requires two rating history entries' USING ERRCODE = '55000';
    END IF;
  END IF;

  DELETE FROM battle_v3.ranked_match_slots WHERE match_id = NEW.id;
  RETURN NEW;
END;
$$;

CREATE TRIGGER capture_ranked_ratings
  AFTER INSERT ON public.battle_rooms
  FOR EACH ROW WHEN (NEW.v3_mode = 'ranked')
  EXECUTE FUNCTION battle_v3.capture_ranked_ratings();

CREATE TRIGGER finalize_ranked_ratings
  AFTER UPDATE OF v3_state ON public.battle_rooms
  FOR EACH ROW WHEN (NEW.v3_mode = 'ranked' AND NEW.v3_state IN ('completed', 'forfeited', 'cancelled', 'expired'))
  EXECUTE FUNCTION battle_v3.finalize_ranked_ratings();

CREATE FUNCTION battle_v3.guard_ranked_participants()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  -- A terminal room can lose its opponent reference through account deletion.
  IF NEW.creator_id IS DISTINCT FROM OLD.creator_id
    OR (NEW.opponent_id IS DISTINCT FROM OLD.opponent_id AND NOT (
      NEW.opponent_id IS NULL AND OLD.v3_state IN ('completed', 'forfeited', 'cancelled', 'expired')
    )) THEN
    RAISE EXCEPTION 'Ranked match participants are immutable' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER guard_ranked_participants
  BEFORE UPDATE OF creator_id, opponent_id ON public.battle_rooms
  FOR EACH ROW WHEN (OLD.v3_mode = 'ranked')
  EXECUTE FUNCTION battle_v3.guard_ranked_participants();

REVOKE EXECUTE ON FUNCTION battle_v3.project_elo(integer, integer, integer),
  battle_v3.lock_ranked_ratings(uuid, uuid), battle_v3.capture_ranked_ratings(), battle_v3.finalize_ranked_ratings(),
  battle_v3.guard_ranked_participants()
  FROM PUBLIC, anon, authenticated;

-- Only trusted server paths can cancel after both players are ready.
-- Account removal is one such path even before the countdown starts.
CREATE OR REPLACE FUNCTION battle_v3.guard_room_lifecycle()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  allowed boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.v3_mode IS NULL THEN
      RETURN NEW;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM battle_v3.settings WHERE singleton AND enabled) THEN
      RAISE EXCEPTION 'Battle V3 admissions are disabled' USING ERRCODE = '55000';
    END IF;

    CASE NEW.v3_mode
      WHEN 'ranked' THEN
        allowed := NEW.v3_state = 'awaiting_acceptance' AND NEW.opponent_id IS NOT NULL;
      WHEN 'private' THEN
        allowed := NEW.v3_state = 'private_room_waiting' AND NEW.opponent_id IS NULL;
    END CASE;
  ELSE
    IF NEW.v3_mode IS DISTINCT FROM OLD.v3_mode THEN
      RAISE EXCEPTION 'Battle mode is immutable' USING ERRCODE = '55000';
    END IF;
    IF OLD.v3_mode IS NULL THEN
      RETURN NEW;
    END IF;

    allowed := CASE OLD.v3_state
      WHEN 'awaiting_acceptance' THEN NEW.v3_state IN ('ready', 'cancelled', 'expired')
      WHEN 'private_room_waiting' THEN NEW.v3_state IN ('ready', 'cancelled', 'expired')
      WHEN 'ready' THEN NEW.v3_state IN ('countdown', 'cancelled')
        OR (OLD.v3_mode = 'private' AND NEW.v3_state = 'private_room_waiting')
      WHEN 'countdown' THEN NEW.v3_state IN ('active', 'cancelled', 'forfeited')
      WHEN 'active' THEN NEW.v3_state IN ('round_results', 'cancelled', 'forfeited')
      WHEN 'round_results' THEN NEW.v3_state IN ('active', 'completed', 'cancelled', 'forfeited')
      ELSE false
    END;
  END IF;

  IF allowed IS NOT TRUE THEN
    RAISE EXCEPTION 'Invalid Battle V3 state transition' USING ERRCODE = '55000';
  END IF;

  IF NEW.creator_id IS NULL OR NEW.creator_id = NEW.opponent_id
    OR (NEW.v3_state IN ('ready', 'countdown', 'active', 'round_results', 'completed', 'forfeited')
        AND NEW.opponent_id IS NULL) THEN
    RAISE EXCEPTION 'Invalid Battle V3 participants' USING ERRCODE = '23514';
  END IF;

  IF (NEW.winner_id IS NOT NULL AND (
      NEW.v3_state NOT IN ('completed', 'forfeited')
      OR (NEW.winner_id IS DISTINCT FROM NEW.creator_id AND NEW.winner_id IS DISTINCT FROM NEW.opponent_id)
    )) OR (NEW.v3_state = 'forfeited' AND NEW.winner_id IS NULL) THEN
    RAISE EXCEPTION 'Invalid Battle V3 winner' USING ERRCODE = '23514';
  END IF;

  -- Row updates hold the match lock. Repeated finalization fails the state check,
  -- so future settlement writes in the same transaction are rolled back too.
  NEW.completed_at := CASE
    WHEN NEW.v3_state IN ('completed', 'cancelled', 'expired', 'forfeited') THEN statement_timestamp()
    ELSE NULL
  END;
  RETURN NEW;
END;
$$;

-- An account can be removed through the existing self-service path while it holds a ranked slot.
CREATE FUNCTION battle_v3.cancel_ranked_match_on_account_deletion()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  UPDATE public.battle_rooms
  SET v3_state = 'cancelled'
  WHERE id = (SELECT match_id FROM battle_v3.ranked_match_slots WHERE user_id = OLD.id)
    AND v3_state NOT IN ('completed', 'forfeited', 'cancelled', 'expired');
  RETURN OLD;
END;
$$;

CREATE TRIGGER cancel_ranked_match_on_account_deletion
  BEFORE DELETE ON auth.users
  FOR EACH ROW EXECUTE FUNCTION battle_v3.cancel_ranked_match_on_account_deletion();

REVOKE EXECUTE ON FUNCTION battle_v3.cancel_ranked_match_on_account_deletion() FROM PUBLIC, anon, authenticated;

COMMIT;
