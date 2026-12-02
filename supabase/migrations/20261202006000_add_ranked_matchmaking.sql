BEGIN;

ALTER TABLE battle_v3.settings
  ADD COLUMN queue_heartbeat_seconds integer NOT NULL DEFAULT 5 CHECK (queue_heartbeat_seconds BETWEEN 1 AND 30),
  ADD COLUMN queue_stale_seconds integer NOT NULL DEFAULT 20 CHECK (queue_stale_seconds BETWEEN 2 AND 120),
  ADD COLUMN decline_limit integer NOT NULL DEFAULT 3 CHECK (decline_limit BETWEEN 1 AND 20),
  ADD COLUMN decline_window_seconds integer NOT NULL DEFAULT 300 CHECK (decline_window_seconds BETWEEN 1 AND 3600),
  ADD COLUMN decline_cooldown_seconds integer NOT NULL DEFAULT 30 CHECK (decline_cooldown_seconds BETWEEN 1 AND 300),
  ADD COLUMN repeat_pair_limit integer NOT NULL DEFAULT 2 CHECK (repeat_pair_limit BETWEEN 1 AND 20),
  ADD COLUMN repeat_pair_window_seconds integer NOT NULL DEFAULT 1800 CHECK (repeat_pair_window_seconds BETWEEN 1 AND 86400),
  ADD CONSTRAINT queue_stale_exceeds_heartbeat CHECK (queue_stale_seconds > queue_heartbeat_seconds),
  ADD CONSTRAINT decline_window_covers_cooldown CHECK (decline_window_seconds >= decline_cooldown_seconds);

ALTER TABLE public.battle_matchmaking_queue
  ADD COLUMN ranked_search_id uuid UNIQUE,
  ADD COLUMN ranked_rating integer,
  ADD COLUMN ranked_status text,
  ADD COLUMN ranked_offer_id uuid REFERENCES public.battle_rooms(id) ON DELETE CASCADE,
  ADD CONSTRAINT ranked_queue_shape CHECK (
    CASE WHEN ranked_search_id IS NULL THEN
      ranked_rating IS NULL AND ranked_status IS NULL AND ranked_offer_id IS NULL
    ELSE
      ranked_rating IS NOT NULL AND ranked_status IS NOT NULL AND (
        (ranked_status = 'searching' AND ranked_offer_id IS NULL) OR
        (ranked_status = 'offered' AND ranked_offer_id IS NOT NULL)
      )
    END
  );

CREATE INDEX ranked_queue_search_idx ON public.battle_matchmaking_queue (ranked_rating, heartbeat_at, created_at)
  WHERE ranked_status = 'searching';
CREATE INDEX ranked_queue_offer_idx ON public.battle_matchmaking_queue (ranked_offer_id)
  WHERE ranked_offer_id IS NOT NULL;

CREATE TABLE battle_v3.ranked_match_rules (
  match_id uuid PRIMARY KEY REFERENCES public.battle_rooms(id) ON DELETE CASCADE,
  question_ids uuid[] NOT NULL CHECK (cardinality(question_ids) = 5),
  seconds_per_question integer NOT NULL DEFAULT 30 CHECK (seconds_per_question = 30),
  points_per_correct integer NOT NULL DEFAULT 1 CHECK (points_per_correct = 1),
  points_per_incorrect integer NOT NULL DEFAULT 0 CHECK (points_per_incorrect = 0),
  draws_allowed boolean NOT NULL DEFAULT true CHECK (draws_allowed)
);

ALTER TABLE battle_v3.ranked_wager_offers
  ADD COLUMN declined_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN declined_at timestamptz,
  DROP CONSTRAINT ranked_wager_offers_cancellation_reason_check,
  ADD CONSTRAINT ranked_wager_offers_cancellation_reason_check
    CHECK (cancellation_reason IN ('offer_changed', 'declined', 'admissions_closed', 'search_cancelled'));

CREATE INDEX ranked_offer_declines_idx ON battle_v3.ranked_wager_offers (declined_by, declined_at DESC)
  WHERE declined_by IS NOT NULL;
CREATE INDEX ranked_pending_rooms_idx ON public.battle_rooms (id)
  WHERE v3_mode = 'ranked' AND v3_state = 'awaiting_acceptance';

ALTER TABLE battle_v3.ranked_match_rules ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON battle_v3.ranked_match_rules FROM PUBLIC, anon, authenticated;

CREATE FUNCTION battle_v3.lock_matchmaking()
RETURNS void LANGUAGE sql SET search_path = '' AS $$
  SELECT pg_advisory_xact_lock(hashtextextended('battle-matchmaking', 0));
$$;

CREATE FUNCTION battle_v3.ranked_search_range(joined_at timestamptz, checked_at timestamptz)
RETURNS integer LANGUAGE sql IMMUTABLE STRICT SET search_path = '' AS $$
  SELECT CASE WHEN checked_at < joined_at + interval '10 seconds' THEN 100
              WHEN checked_at < joined_at + interval '20 seconds' THEN 200
              WHEN checked_at < joined_at + interval '40 seconds' THEN 300
              ELSE 400 END;
$$;

CREATE FUNCTION battle_v3.legacy_battle_busy(player uuid)
RETURNS boolean LANGUAGE sql STABLE STRICT SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.battle_rooms WHERE (status = 'waiting' AND creator_id = player)
      OR (status = 'active' AND player IN (creator_id, opponent_id))
  );
$$;

CREATE FUNCTION battle_v3.ranked_battle_busy(player uuid)
RETURNS boolean LANGUAGE sql STABLE STRICT SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM battle_v3.ranked_match_slots WHERE user_id = player)
    OR EXISTS (
      SELECT 1 FROM public.battle_rooms WHERE v3_mode = 'private'
        AND v3_state NOT IN ('completed', 'cancelled', 'expired', 'forfeited')
        AND player IN (creator_id, opponent_id)
    );
$$;

CREATE FUNCTION battle_v3.ranked_cooldown_until(player uuid, checked_at timestamptz, settings battle_v3.settings)
RETURNS timestamptz LANGUAGE sql STABLE STRICT SET search_path = '' AS $$
  SELECT max(declined_at) + make_interval(secs => settings.decline_cooldown_seconds)
  FROM battle_v3.ranked_wager_offers
  WHERE declined_by = player AND declined_at > checked_at - make_interval(secs => settings.decline_window_seconds)
  HAVING count(*) >= settings.decline_limit
    AND max(declined_at) > checked_at - make_interval(secs => settings.decline_cooldown_seconds);
$$;

CREATE INDEX ranked_pair_history_idx ON battle_v3.ranked_rating_snapshots
  (least(creator_id, opponent_id), greatest(creator_id, opponent_id), created_at DESC);

CREATE FUNCTION battle_v3.ranked_pair_available(first_player uuid, second_player uuid, checked_at timestamptz, settings battle_v3.settings)
RETURNS boolean LANGUAGE sql STABLE STRICT SET search_path = '' AS $$
  SELECT count(*) < settings.repeat_pair_limit
  FROM battle_v3.ranked_rating_snapshots AS pair
  JOIN public.battle_rooms AS room ON room.id = pair.match_id
  WHERE least(pair.creator_id, pair.opponent_id) = least(first_player, second_player)
    AND greatest(pair.creator_id, pair.opponent_id) = greatest(first_player, second_player)
    AND room.started_at > checked_at - make_interval(secs => settings.repeat_pair_window_seconds);
$$;

-- Prefer subjects used the fewest times, then difficulty levels used the fewest times.
-- Untagged questions fill spare slots when there are insufficient tagged questions.
CREATE FUNCTION battle_v3.select_ranked_questions()
RETURNS uuid[] LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  assigned uuid[] := ARRAY[]::uuid[];
  selected_subjects uuid[] := ARRAY[]::uuid[];
  selected_difficulties integer[] := ARRAY[]::integer[];
  question record;
BEGIN
  FOR slot IN 1..5 LOOP
    SELECT candidate.id, candidate.subject_id, candidate.difficulty INTO question
    FROM public.questions AS candidate
    WHERE NOT (candidate.id = ANY(assigned))
      AND EXISTS (
        SELECT 1 FROM public.answer_choices AS choice
        WHERE choice.question_id = candidate.id AND choice.is_correct
      )
      AND EXISTS (
        SELECT 1 FROM public.answer_choices AS choice
        WHERE choice.question_id = candidate.id AND NOT choice.is_correct
      )
    ORDER BY candidate.subject_id IS NULL,
      cardinality(array_positions(selected_subjects, candidate.subject_id)),
      cardinality(array_positions(selected_difficulties, candidate.difficulty)), random()
    LIMIT 1;

    IF NOT FOUND THEN RETURN NULL; END IF;
    assigned := array_append(assigned, question.id);
    selected_subjects := array_append(selected_subjects, question.subject_id);
    selected_difficulties := array_append(selected_difficulties, question.difficulty);
  END LOOP;
  RETURN assigned;
END;
$$;

CREATE FUNCTION battle_v3.resolve_ranked_queue_offer()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  offer battle_v3.ranked_wager_offers;
BEGIN
  IF NEW.v3_state = 'ready' THEN
    DELETE FROM public.battle_matchmaking_queue WHERE ranked_offer_id = NEW.id;

    -- Only matchmaking-issued offers have server-owned ranked rules.
    IF EXISTS (SELECT 1 FROM battle_v3.ranked_match_rules WHERE match_id = NEW.id) THEN
      UPDATE public.battle_rooms SET v3_state = 'countdown' WHERE id = NEW.id;
      UPDATE public.battle_rooms SET v3_state = 'active', started_at = clock_timestamp() WHERE id = NEW.id;
    END IF;
  ELSE
    SELECT * INTO STRICT offer FROM battle_v3.ranked_wager_offers WHERE match_id = NEW.id;
    IF EXISTS (SELECT 1 FROM battle_v3.settings WHERE singleton AND enabled) THEN
      UPDATE public.battle_matchmaking_queue AS entry
      SET ranked_status = 'searching', ranked_offer_id = NULL, ranked_rating = rating.rating
      FROM battle_v3.player_ratings AS rating
      WHERE entry.ranked_offer_id = NEW.id AND rating.user_id = entry.user_id
        AND (offer.cancellation_reason = 'offer_changed'
          OR (entry.user_id = NEW.creator_id AND offer.creator_accepted_at IS NOT NULL)
          OR (entry.user_id = NEW.opponent_id AND offer.opponent_accepted_at IS NOT NULL));
    END IF;
    DELETE FROM public.battle_matchmaking_queue WHERE ranked_offer_id = NEW.id;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER resolve_ranked_queue_offer
  AFTER UPDATE OF v3_state ON public.battle_rooms
  FOR EACH ROW WHEN (OLD.v3_mode = 'ranked' AND OLD.v3_state = 'awaiting_acceptance'
    AND NEW.v3_state IN ('ready', 'cancelled', 'expired'))
  EXECUTE FUNCTION battle_v3.resolve_ranked_queue_offer();

CREATE FUNCTION battle_v3.expire_ranked_searches(checked_at timestamptz, stale_seconds integer)
RETURNS void LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  UPDATE public.battle_rooms AS room SET v3_state = 'expired'
  FROM battle_v3.ranked_wager_offers AS offer
  WHERE room.id = offer.match_id AND room.v3_mode = 'ranked'
    AND room.v3_state = 'awaiting_acceptance' AND offer.expires_at <= checked_at;

  DELETE FROM public.battle_matchmaking_queue
  WHERE ranked_status = 'searching' AND heartbeat_at <= checked_at - make_interval(secs => stale_seconds);
END;
$$;

CREATE FUNCTION battle_v3.ranked_search_view(player uuid, checked_at timestamptz, settings battle_v3.settings)
RETURNS jsonb LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  entry public.battle_matchmaking_queue;
  offered_match uuid;
  match_state battle_v3.room_state;
  cooldown_until timestamptz;
BEGIN
  SELECT * INTO entry FROM public.battle_matchmaking_queue WHERE user_id = player AND ranked_search_id IS NOT NULL;
  SELECT room.id, room.v3_state INTO offered_match, match_state
  FROM battle_v3.ranked_match_slots AS slot
  JOIN public.battle_rooms AS room ON room.id = slot.match_id
  WHERE slot.user_id = player;

  IF offered_match IS NOT NULL THEN
    RETURN jsonb_build_object('status', CASE WHEN match_state = 'awaiting_acceptance' THEN 'offer' ELSE 'active' END,
      'search_id', entry.ranked_search_id, 'heartbeat_seconds', settings.queue_heartbeat_seconds,
      'offer', battle_v3.ranked_offer_view(offered_match));
  END IF;

  IF NOT settings.enabled THEN RETURN jsonb_build_object('status', 'unavailable'); END IF;
  IF battle_v3.legacy_battle_busy(player) OR battle_v3.ranked_battle_busy(player) THEN
    RETURN jsonb_build_object('status', 'busy');
  END IF;

  IF entry.ranked_status = 'searching' THEN
    RETURN jsonb_build_object('status', 'searching', 'search_id', entry.ranked_search_id,
      'rating', entry.ranked_rating, 'placements', (SELECT placement_matches_completed FROM battle_v3.player_ratings WHERE user_id = player),
      'elapsed_seconds', greatest(0, floor(extract(epoch FROM checked_at - entry.created_at))),
      'rating_range', battle_v3.ranked_search_range(entry.created_at, checked_at),
      'heartbeat_seconds', settings.queue_heartbeat_seconds);
  END IF;

  cooldown_until := battle_v3.ranked_cooldown_until(player, checked_at, settings);
  IF cooldown_until IS NOT NULL THEN
    RETURN jsonb_build_object('status', 'cooldown', 'seconds_left', ceil(extract(epoch FROM cooldown_until - checked_at)));
  END IF;
  RETURN jsonb_build_object('status', 'idle');
END;
$$;

CREATE FUNCTION public.get_ranked_matchmaking()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  player uuid := auth.uid();
  settings battle_v3.settings;
  checked_at timestamptz;
BEGIN
  IF player IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501'; END IF;
  PERFORM battle_v3.lock_matchmaking();
  SELECT * INTO STRICT settings FROM battle_v3.settings WHERE singleton;
  checked_at := clock_timestamp();
  PERFORM battle_v3.expire_ranked_searches(checked_at, settings.queue_stale_seconds);
  RETURN battle_v3.ranked_search_view(player, checked_at, settings);
END;
$$;

-- An explicit search starts with no ID. Polls only renew an existing ID, so an
-- in-flight request cannot recreate a cancelled search or overwrite a new one.
CREATE FUNCTION public.find_ranked_match(search_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  player uuid := auth.uid();
  settings battle_v3.settings;
  entry public.battle_matchmaking_queue;
  checked_at timestamptz;
  current_player_rating integer;
  opponent uuid;
  questions uuid[];
  new_match_id uuid;
  search_status jsonb;
BEGIN
  IF player IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501'; END IF;
  PERFORM battle_v3.lock_matchmaking();
  SELECT * INTO STRICT settings FROM battle_v3.settings WHERE singleton;
  checked_at := clock_timestamp();
  PERFORM battle_v3.expire_ranked_searches(checked_at, settings.queue_stale_seconds);
  search_status := battle_v3.ranked_search_view(player, checked_at, settings);

  IF search_status->>'status' = 'offer' THEN
    UPDATE public.battle_matchmaking_queue SET heartbeat_at = checked_at
    WHERE user_id = player AND ranked_search_id = search_id;
    RETURN search_status;
  END IF;
  IF search_status->>'status' NOT IN ('idle', 'searching') THEN RETURN search_status; END IF;

  SELECT * INTO entry FROM public.battle_matchmaking_queue WHERE user_id = player AND ranked_search_id IS NOT NULL;
  IF search_id IS NOT NULL AND entry.ranked_search_id IS DISTINCT FROM search_id THEN RETURN search_status; END IF;

  SELECT player_rating.rating INTO STRICT current_player_rating FROM battle_v3.player_ratings AS player_rating WHERE user_id = player;
  INSERT INTO public.battle_matchmaking_queue
    (user_id, wager_points, question_count, seconds_per_question, created_at, heartbeat_at, ranked_search_id, ranked_rating, ranked_status)
  VALUES (player, 0, 5, 30, checked_at, checked_at, gen_random_uuid(), current_player_rating, 'searching')
  ON CONFLICT (user_id) DO UPDATE SET
    created_at = CASE WHEN battle_matchmaking_queue.ranked_search_id IS NULL THEN EXCLUDED.created_at ELSE battle_matchmaking_queue.created_at END,
    heartbeat_at = EXCLUDED.heartbeat_at,
    ranked_search_id = coalesce(battle_matchmaking_queue.ranked_search_id, EXCLUDED.ranked_search_id),
    ranked_rating = EXCLUDED.ranked_rating, ranked_status = EXCLUDED.ranked_status
  RETURNING * INTO entry;
  DELETE FROM battle_v3.ranked_requeue_requests WHERE user_id = player;

  SELECT candidate.user_id INTO opponent
  FROM (
    SELECT other.user_id
    FROM public.battle_matchmaking_queue AS other
    JOIN battle_v3.player_ratings AS rating_snapshot ON rating_snapshot.user_id = other.user_id
    WHERE other.ranked_status = 'searching' AND other.user_id <> player
      AND other.ranked_rating = rating_snapshot.rating
      AND other.heartbeat_at > checked_at - make_interval(secs => settings.queue_stale_seconds)
      AND other.ranked_rating BETWEEN current_player_rating::bigint - 400 AND current_player_rating::bigint + 400
      AND abs(other.ranked_rating::bigint - current_player_rating) <= least(
        battle_v3.ranked_search_range(other.created_at, checked_at),
        battle_v3.ranked_search_range(entry.created_at, checked_at)
      )
      AND NOT battle_v3.legacy_battle_busy(other.user_id) AND NOT battle_v3.ranked_battle_busy(other.user_id)
      AND battle_v3.ranked_pair_available(player, other.user_id, checked_at, settings)
    -- Prefer close ratings and give longer waits a bounded priority boost.
    ORDER BY abs(other.ranked_rating::bigint - current_player_rating)
      - least(60, extract(epoch FROM checked_at - other.created_at)), other.created_at, other.user_id
    LIMIT 3
  ) AS candidate
  ORDER BY random()
  LIMIT 1;

  IF opponent IS NOT NULL THEN
    PERFORM battle_v3.lock_ranked_ratings(player, opponent);
    IF EXISTS (
      SELECT 1 FROM public.battle_matchmaking_queue AS queue
      JOIN battle_v3.player_ratings AS current_rating ON current_rating.user_id = queue.user_id
      WHERE queue.user_id IN (player, opponent) AND queue.ranked_rating <> current_rating.rating
    ) THEN
      RETURN battle_v3.ranked_search_view(player, clock_timestamp(), settings);
    END IF;
    questions := battle_v3.select_ranked_questions();
    IF questions IS NULL THEN RAISE EXCEPTION 'Not enough eligible ranked questions' USING ERRCODE = '55000'; END IF;
    checked_at := clock_timestamp();
    IF EXISTS (
      SELECT 1 FROM public.battle_matchmaking_queue
      WHERE user_id IN (player, opponent)
        AND heartbeat_at <= checked_at - make_interval(secs => settings.queue_stale_seconds)
    ) THEN
      PERFORM battle_v3.expire_ranked_searches(checked_at, settings.queue_stale_seconds);
      RETURN battle_v3.ranked_search_view(player, checked_at, settings);
    END IF;
    INSERT INTO public.battle_rooms (creator_id, opponent_id, status, v3_mode, v3_state)
    VALUES (opponent, player, 'v3', 'ranked', 'awaiting_acceptance') RETURNING id INTO new_match_id;
    INSERT INTO battle_v3.ranked_match_rules (match_id, question_ids) VALUES (new_match_id, questions);
    UPDATE public.battle_matchmaking_queue SET ranked_status = 'offered', ranked_offer_id = new_match_id
    WHERE user_id IN (player, opponent);
  END IF;

  RETURN battle_v3.ranked_search_view(player, clock_timestamp(), settings);
END;
$$;

CREATE FUNCTION public.cancel_ranked_matchmaking(search_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  player uuid := auth.uid();
  cancelled_match uuid;
  settings battle_v3.settings;
  checked_at timestamptz;
BEGIN
  IF player IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501'; END IF;
  PERFORM battle_v3.lock_matchmaking();
  SELECT * INTO STRICT settings FROM battle_v3.settings WHERE singleton;
  checked_at := clock_timestamp();
  PERFORM battle_v3.expire_ranked_searches(checked_at, settings.queue_stale_seconds);
  DELETE FROM public.battle_matchmaking_queue WHERE user_id = player AND ranked_search_id = search_id
    RETURNING ranked_offer_id INTO cancelled_match;

  IF FOUND THEN
    DELETE FROM battle_v3.ranked_requeue_requests WHERE user_id = player;
    IF cancelled_match IS NOT NULL THEN
      UPDATE battle_v3.ranked_wager_offers SET cancellation_reason = 'search_cancelled' WHERE match_id = cancelled_match;
      UPDATE public.battle_rooms SET v3_state = 'cancelled' WHERE id = cancelled_match AND v3_state = 'awaiting_acceptance';
    END IF;
  END IF;
  RETURN battle_v3.ranked_search_view(player, checked_at, settings);
END;
$$;

-- Public Phase 4 entry points share the queue lock, so cancellation, expiration
-- and bilateral acceptance see one consistent result across tabs.
ALTER FUNCTION public.get_ranked_match_offer(uuid) SET SCHEMA battle_v3;
ALTER FUNCTION public.respond_to_ranked_offer(uuid, boolean) SET SCHEMA battle_v3;
REVOKE EXECUTE ON FUNCTION battle_v3.get_ranked_match_offer(uuid), battle_v3.respond_to_ranked_offer(uuid, boolean)
  FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.get_ranked_match_offer(target_room_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM battle_v3.lock_matchmaking();
  RETURN battle_v3.get_ranked_match_offer(target_room_id);
END;
$$;

CREATE FUNCTION public.respond_to_ranked_offer(target_room_id uuid, accept_offer boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  player uuid := auth.uid();
  pending boolean;
  response jsonb;
BEGIN
  PERFORM battle_v3.lock_matchmaking();
  SELECT EXISTS(SELECT 1 FROM public.battle_rooms WHERE id = target_room_id
    AND v3_mode = 'ranked' AND v3_state = 'awaiting_acceptance' AND player IN (creator_id, opponent_id))
  INTO pending;
  response := battle_v3.respond_to_ranked_offer(target_room_id, accept_offer);

  IF pending AND NOT accept_offer AND response->>'cancellation_reason' = 'declined' THEN
    UPDATE battle_v3.ranked_wager_offers SET declined_by = player, declined_at = clock_timestamp()
    WHERE match_id = target_room_id AND declined_at IS NULL;
    -- A player can withdraw their own acceptance before the second acceptance.
    -- They explicitly declined, so do not requeue them even if previously accepted.
    DELETE FROM public.battle_matchmaking_queue WHERE user_id = player AND ranked_status = 'searching';
  END IF;

  RETURN response;
END;
$$;

-- Legacy room creation and activation share the lock with ranked admission.
-- A legacy room can still finish even if its participants subsequently queue.
CREATE FUNCTION battle_v3.guard_legacy_matchmaking()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM battle_v3.lock_matchmaking();

  IF battle_v3.ranked_battle_busy(NEW.creator_id)
    OR coalesce(battle_v3.ranked_battle_busy(NEW.opponent_id), false)
    OR EXISTS (
      SELECT 1 FROM public.battle_matchmaking_queue AS entry CROSS JOIN battle_v3.settings AS settings
      WHERE settings.enabled AND entry.ranked_status = 'searching' AND entry.user_id IN (NEW.creator_id, NEW.opponent_id)
        AND entry.heartbeat_at > clock_timestamp() - make_interval(secs => settings.queue_stale_seconds)
    ) THEN
    RAISE EXCEPTION 'Cancel ranked matchmaking before joining another battle' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER guard_legacy_matchmaking_insert
  BEFORE INSERT ON public.battle_rooms FOR EACH ROW
  WHEN (NEW.v3_mode IS NULL AND NEW.status IN ('waiting', 'active'))
  EXECUTE FUNCTION battle_v3.guard_legacy_matchmaking();

CREATE TRIGGER guard_legacy_matchmaking_activate
  BEFORE UPDATE OF status, creator_id, opponent_id ON public.battle_rooms FOR EACH ROW
  WHEN (NEW.v3_mode IS NULL AND NEW.status IN ('waiting', 'active') AND
    (OLD.status, OLD.creator_id, OLD.opponent_id) IS DISTINCT FROM (NEW.status, NEW.creator_id, NEW.opponent_id))
  EXECUTE FUNCTION battle_v3.guard_legacy_matchmaking();

REVOKE EXECUTE ON FUNCTION battle_v3.lock_matchmaking(), battle_v3.ranked_search_range(timestamptz, timestamptz),
  battle_v3.legacy_battle_busy(uuid), battle_v3.ranked_battle_busy(uuid),
  battle_v3.ranked_cooldown_until(uuid, timestamptz, battle_v3.settings),
  battle_v3.ranked_pair_available(uuid, uuid, timestamptz, battle_v3.settings), battle_v3.select_ranked_questions(),
  battle_v3.resolve_ranked_queue_offer(), battle_v3.expire_ranked_searches(timestamptz, integer),
  battle_v3.ranked_search_view(uuid, timestamptz, battle_v3.settings), battle_v3.guard_legacy_matchmaking(),
  public.get_ranked_matchmaking(), public.find_ranked_match(uuid), public.cancel_ranked_matchmaking(uuid),
  public.get_ranked_match_offer(uuid), public.respond_to_ranked_offer(uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_ranked_matchmaking(), public.find_ranked_match(uuid), public.cancel_ranked_matchmaking(uuid),
  public.get_ranked_match_offer(uuid), public.respond_to_ranked_offer(uuid, boolean) TO authenticated;



ALTER FUNCTION public.create_battle_room(integer, integer, integer) SET SCHEMA battle_v3;
ALTER FUNCTION public.join_battle_room(uuid) SET SCHEMA battle_v3;
REVOKE EXECUTE ON FUNCTION battle_v3.create_battle_room(integer, integer, integer), battle_v3.join_battle_room(uuid)
  FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.create_battle_room(wager integer, question_count integer, seconds_per_question integer)
RETURNS public.battle_rooms LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM battle_v3.lock_matchmaking();
  RETURN battle_v3.create_battle_room(wager, question_count, seconds_per_question);
END;
$$;

CREATE FUNCTION public.join_battle_room(target_room_id uuid)
RETURNS public.battle_rooms LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM battle_v3.lock_matchmaking();
  RETURN battle_v3.join_battle_room(target_room_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.cancel_battle_matchmaking()
RETURNS public.battle_rooms LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  player uuid := auth.uid();
  matched_room public.battle_rooms;
BEGIN
  IF player IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501'; END IF;
  PERFORM battle_v3.lock_matchmaking();

  DELETE FROM public.battle_matchmaking_queue WHERE user_id = player AND ranked_search_id IS NULL;
  SELECT * INTO matched_room FROM public.battle_rooms
  WHERE status = 'active' AND player IN (creator_id, opponent_id)
  ORDER BY started_at DESC NULLS LAST LIMIT 1;
  RETURN matched_room;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.create_battle_room(integer, integer, integer), public.join_battle_room(uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_battle_room(integer, integer, integer), public.join_battle_room(uuid)
  TO authenticated;

CREATE OR REPLACE FUNCTION public.find_battle_match(
  wager integer,
  requested_question_count integer,
  requested_seconds_per_question integer
)
RETURNS public.battle_rooms
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  current_user_id uuid := auth.uid();
  opponent_user_id uuid;
  current_balance bigint;
  opponent_balance bigint;
  selected_question_ids uuid[];
  matched_room public.battle_rooms;
  new_room_id uuid := gen_random_uuid();
BEGIN
  IF current_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;
  IF wager IS NULL OR wager < 0 THEN
    RAISE EXCEPTION 'Wager must be a non-negative integer';
  END IF;
  IF requested_question_count IS NULL OR requested_question_count NOT BETWEEN 1 AND 20 THEN
    RAISE EXCEPTION 'Question count must be between 1 and 20';
  END IF;
  IF requested_seconds_per_question IS NULL OR requested_seconds_per_question NOT BETWEEN 5 AND 300 THEN
    RAISE EXCEPTION 'Time per question must be between 5 and 300 seconds';
  END IF;

  PERFORM battle_v3.lock_matchmaking();
  DELETE FROM public.battle_matchmaking_queue AS entry USING battle_v3.settings AS settings
  WHERE entry.user_id = current_user_id AND entry.ranked_status = 'searching'
    AND (NOT settings.enabled OR entry.heartbeat_at <= clock_timestamp() - make_interval(secs => settings.queue_stale_seconds));

  IF battle_v3.ranked_battle_busy(current_user_id)
    OR EXISTS (SELECT 1 FROM public.battle_matchmaking_queue WHERE user_id = current_user_id AND ranked_search_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Cancel ranked matchmaking before starting a legacy search' USING ERRCODE = '55000';
  END IF;

  SELECT * INTO matched_room
  FROM public.battle_rooms
  WHERE status = 'active'
    AND (creator_id = current_user_id OR opponent_id = current_user_id)
  ORDER BY started_at DESC NULLS LAST
  LIMIT 1;
  IF matched_room.id IS NOT NULL THEN
    DELETE FROM public.battle_matchmaking_queue WHERE user_id = current_user_id;
    RETURN matched_room;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.battle_rooms
    WHERE creator_id = current_user_id AND status = 'waiting'
  ) THEN
    RAISE EXCEPTION 'Cancel your waiting battle room before finding a match';
  END IF;

  INSERT INTO public.profile_points (user_id, balance)
  VALUES (current_user_id, 0) ON CONFLICT (user_id) DO NOTHING;

  SELECT balance INTO current_balance FROM public.profile_points WHERE user_id = current_user_id;
  IF current_balance < wager THEN RAISE EXCEPTION 'Insufficient points'; END IF;

  DELETE FROM public.battle_matchmaking_queue
  WHERE ranked_search_id IS NULL AND created_at <= now() - interval '15 minutes';

  SELECT queue.user_id INTO opponent_user_id
  FROM public.battle_matchmaking_queue AS queue
  LEFT JOIN public.profile_points AS points ON points.user_id = queue.user_id
  WHERE queue.user_id <> current_user_id
    AND queue.ranked_search_id IS NULL
    AND NOT battle_v3.ranked_battle_busy(queue.user_id)
    AND queue.wager_points = wager
    AND queue.question_count = requested_question_count
    AND queue.seconds_per_question = requested_seconds_per_question
    AND queue.heartbeat_at >= now() - interval '10 seconds'
    AND (wager = 0 OR COALESCE(points.balance, 0) >= wager)
    AND NOT battle_v3.legacy_battle_busy(queue.user_id)
  ORDER BY random()
  LIMIT 1
  FOR UPDATE OF queue SKIP LOCKED;

  IF opponent_user_id IS NULL THEN
    INSERT INTO public.battle_matchmaking_queue (
      user_id,
      wager_points,
      question_count,
      seconds_per_question,
      heartbeat_at
    )
    VALUES (
      current_user_id,
      wager,
      requested_question_count,
      requested_seconds_per_question,
      now()
    )
    ON CONFLICT (user_id) DO UPDATE SET
      wager_points = EXCLUDED.wager_points,
      question_count = EXCLUDED.question_count,
      seconds_per_question = EXCLUDED.seconds_per_question,
      heartbeat_at = now();
    RETURN NULL;
  END IF;

  -- Lock both balances in a stable order, then verify again immediately before
  -- taking either wager. Any failure rolls the entire match back atomically.
  PERFORM 1
  FROM public.profile_points
  WHERE user_id IN (current_user_id, opponent_user_id)
  ORDER BY user_id
  FOR UPDATE;

  SELECT balance INTO current_balance
  FROM public.profile_points
  WHERE user_id = current_user_id;
  SELECT balance INTO opponent_balance
  FROM public.profile_points
  WHERE user_id = opponent_user_id;

  IF current_balance < wager THEN
    DELETE FROM public.battle_matchmaking_queue WHERE user_id = current_user_id;
    RAISE EXCEPTION 'Insufficient points';
  END IF;
  IF opponent_balance < wager THEN
    DELETE FROM public.battle_matchmaking_queue WHERE user_id = opponent_user_id;
    INSERT INTO public.battle_matchmaking_queue (
      user_id, wager_points, question_count, seconds_per_question, heartbeat_at
    ) VALUES (
      current_user_id, wager, requested_question_count, requested_seconds_per_question, now()
    )
    ON CONFLICT (user_id) DO UPDATE SET heartbeat_at = now();
    RETURN NULL;
  END IF;

  SELECT ARRAY(
    SELECT id FROM public.questions
    ORDER BY random()
    LIMIT requested_question_count
  ) INTO selected_question_ids;

  IF COALESCE(array_length(selected_question_ids, 1), 0) < requested_question_count THEN
    RAISE EXCEPTION 'Not enough battle questions available for the selected count';
  END IF;

  IF wager > 0 THEN
    PERFORM public.adjust_user_points(
      opponent_user_id,
      -wager,
      'battle_wager_lock',
      jsonb_build_object('room_id', new_room_id, 'matchmaking', true)
    );
    PERFORM public.adjust_user_points(
      current_user_id,
      -wager,
      'battle_wager_lock',
      jsonb_build_object('room_id', new_room_id, 'matchmaking', true)
    );
  END IF;

  INSERT INTO public.battle_rooms (
    id,
    creator_id,
    opponent_id,
    status,
    wager_points,
    question_ids,
    time_per_question_seconds,
    started_at
  ) VALUES (
    new_room_id,
    opponent_user_id,
    current_user_id,
    'active',
    wager,
    selected_question_ids,
    requested_seconds_per_question,
    now()
  )
  RETURNING * INTO matched_room;

  DELETE FROM public.battle_matchmaking_queue
  WHERE user_id IN (current_user_id, opponent_user_id);

  RETURN matched_room;
END;
$$;

COMMIT;
