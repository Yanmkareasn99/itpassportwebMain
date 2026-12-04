BEGIN;

CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

-- Bind the crypto functions to the installed extension schema, including existing installations.
DO $migration$
DECLARE
  crypto_schema name;
BEGIN
  SELECT namespace.nspname INTO STRICT crypto_schema
  FROM pg_catalog.pg_extension AS extension
  JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = extension.extnamespace
  WHERE extension.extname = 'pgcrypto';

  EXECUTE format(
    'CREATE FUNCTION battle_v3.private_random_bytes(amount integer) RETURNS bytea LANGUAGE sql VOLATILE STRICT SET search_path = %L AS %L',
    '', format('SELECT %I.gen_random_bytes(amount)', crypto_schema)
  );
  EXECUTE format(
    'CREATE FUNCTION battle_v3.private_code_hmac(code text, secret bytea) RETURNS bytea LANGUAGE sql IMMUTABLE STRICT SET search_path = %L AS %L',
    '', format('SELECT %I.hmac(convert_to(code, ''UTF8''), secret, ''sha256'')', crypto_schema)
  );
END;
$migration$;

CREATE TABLE battle_v3.private_invite_secret (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  secret bytea NOT NULL CHECK (octet_length(secret) = 32)
);

INSERT INTO battle_v3.private_invite_secret (secret) VALUES (battle_v3.private_random_bytes(32));

CREATE TABLE battle_v3.private_room_rules (
  room_id uuid PRIMARY KEY REFERENCES public.battle_rooms(id) ON DELETE CASCADE,
  version uuid NOT NULL DEFAULT gen_random_uuid(),
  question_count integer NOT NULL CHECK (question_count IN (5, 10, 15, 20)),
  seconds_per_question integer NOT NULL CHECK (seconds_per_question IN (15, 30, 60)),
  subject_id uuid,
  subject_name text,
  question_ids uuid[] NOT NULL CHECK (cardinality(question_ids) = question_count),
  previous_questions uuid[] NOT NULL DEFAULT ARRAY[]::uuid[],
  waiting_until timestamptz,
  host_ready boolean NOT NULL DEFAULT false,
  guest_ready boolean NOT NULL DEFAULT false
);

CREATE INDEX private_room_expiry_idx ON battle_v3.private_room_rules (waiting_until) WHERE waiting_until IS NOT NULL;
CREATE INDEX private_room_host_idx ON public.battle_rooms (creator_id, created_at DESC) WHERE v3_mode = 'private';
CREATE INDEX private_room_guest_idx ON public.battle_rooms (opponent_id, created_at DESC) WHERE v3_mode = 'private';

CREATE TABLE battle_v3.private_room_codes (
  digest bytea PRIMARY KEY CHECK (octet_length(digest) = 32),
  issue_id uuid NOT NULL DEFAULT gen_random_uuid(),
  room_id uuid NOT NULL REFERENCES battle_v3.private_room_rules(room_id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  invalidated_at timestamptz
);

CREATE UNIQUE INDEX private_room_one_invite_idx ON battle_v3.private_room_codes (room_id) WHERE invalidated_at IS NULL;
CREATE INDEX private_room_invite_expiry_idx ON battle_v3.private_room_codes (expires_at);
CREATE INDEX private_room_invite_room_idx ON battle_v3.private_room_codes (room_id);

CREATE TABLE battle_v3.private_join_attempts (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  window_started_at timestamptz NOT NULL,
  failures integer NOT NULL CHECK (failures BETWEEN 1 AND 5)
);

CREATE TABLE battle_v3.private_rematches (
  room_id uuid PRIMARY KEY REFERENCES battle_v3.private_room_rules(room_id) ON DELETE CASCADE,
  host_agreed boolean,
  guest_agreed boolean,
  new_room_id uuid REFERENCES battle_v3.private_room_rules(room_id) ON DELETE SET NULL,
  matched_at timestamptz
);

ALTER TABLE battle_v3.private_invite_secret ENABLE ROW LEVEL SECURITY;
ALTER TABLE battle_v3.private_room_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE battle_v3.private_room_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE battle_v3.private_join_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE battle_v3.private_rematches ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE battle_v3.private_invite_secret, battle_v3.private_room_rules, battle_v3.private_room_codes,
  battle_v3.private_join_attempts, battle_v3.private_rematches FROM PUBLIC, anon, authenticated;

CREATE FUNCTION battle_v3.private_code_digest(code text)
RETURNS bytea LANGUAGE sql STABLE STRICT SET search_path = '' AS $$
  SELECT battle_v3.private_code_hmac(code, secret) FROM battle_v3.private_invite_secret WHERE singleton;
$$;

CREATE FUNCTION battle_v3.invalidate_private_invite()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE battle_v3.private_room_codes SET invalidated_at = clock_timestamp()
  WHERE room_id = NEW.id AND invalidated_at IS NULL;
  RETURN NEW;
END;
$$;

CREATE TRIGGER invalidate_private_invite
  AFTER UPDATE OF v3_state ON public.battle_rooms FOR EACH ROW
  WHEN (OLD.v3_mode = 'private' AND NEW.v3_state IS DISTINCT FROM OLD.v3_state
    AND NEW.v3_state <> 'private_room_waiting')
  EXECUTE FUNCTION battle_v3.invalidate_private_invite();

CREATE FUNCTION battle_v3.expire_private_rooms(checked_at timestamptz)
RETURNS void LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  UPDATE public.battle_rooms AS room SET v3_state = 'expired'
  FROM battle_v3.private_room_rules AS rules
  WHERE room.id = rules.room_id AND room.v3_state = 'private_room_waiting' AND rules.waiting_until <= checked_at;

  DELETE FROM battle_v3.private_room_codes WHERE expires_at <= checked_at;
END;
$$;

-- An unvisited, expired private room must not block ranked or legacy admission.
CREATE OR REPLACE FUNCTION battle_v3.ranked_battle_busy(player uuid)
RETURNS boolean LANGUAGE sql STABLE STRICT SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM battle_v3.ranked_match_slots WHERE user_id = player)
    OR EXISTS (
      SELECT 1 FROM public.battle_rooms AS room
      LEFT JOIN battle_v3.private_room_rules AS rules ON rules.room_id = room.id
      WHERE room.v3_mode = 'private' AND room.v3_state NOT IN ('completed', 'cancelled', 'expired', 'forfeited')
        AND player IN (room.creator_id, room.opponent_id)
        AND (room.v3_state <> 'private_room_waiting' OR rules.waiting_until IS NULL OR rules.waiting_until > statement_timestamp())
    );
$$;

CREATE FUNCTION battle_v3.require_private_admission(player uuid)
RETURNS void LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  config battle_v3.settings;
  checked_at timestamptz := clock_timestamp();
BEGIN
  SELECT * INTO STRICT config FROM battle_v3.settings WHERE singleton;
  IF NOT config.enabled THEN
    RAISE EXCEPTION 'privateRoom.unavailable' USING ERRCODE = '55000';
  END IF;
  PERFORM battle_v3.expire_ranked_searches(checked_at, config.queue_stale_seconds);
  IF battle_v3.ranked_battle_busy(player) OR battle_v3.legacy_battle_busy(player)
    OR EXISTS (
      SELECT 1 FROM public.battle_matchmaking_queue AS entry
      WHERE entry.user_id = player AND entry.ranked_status = 'searching'
        AND entry.heartbeat_at > checked_at - make_interval(secs => config.queue_stale_seconds)
    ) THEN
    RAISE EXCEPTION 'privateRoom.busy' USING ERRCODE = '55000';
  END IF;
END;
$$;

CREATE FUNCTION battle_v3.private_room_for_viewer(target_room_id uuid, host_only boolean DEFAULT false)
RETURNS public.battle_rooms LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  player uuid := auth.uid();
  room public.battle_rooms;
BEGIN
  IF player IS NULL THEN RAISE EXCEPTION 'privateRoom.unavailable' USING ERRCODE = '42501'; END IF;

  SELECT battle.* INTO room
  FROM public.battle_rooms AS battle JOIN battle_v3.private_room_rules AS rules ON rules.room_id = battle.id
  WHERE battle.id = target_room_id AND (player = battle.creator_id OR (NOT host_only AND player = battle.opponent_id))
  FOR UPDATE OF battle;

  IF NOT FOUND THEN RAISE EXCEPTION 'privateRoom.unavailable' USING ERRCODE = '42501'; END IF;
  RETURN room;
END;
$$;

CREATE FUNCTION battle_v3.private_room_view(target_room_id uuid, player uuid)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'room_id', room.id, 'state', room.v3_state, 'is_host', player = room.creator_id,
    'version', rules.version, 'question_count', rules.question_count, 'seconds_per_question', rules.seconds_per_question,
    'subject_id', rules.subject_id, 'subject_name', rules.subject_name,
    'waiting_until', rules.waiting_until, 'invite_id', invite.issue_id,
    'host', jsonb_build_object('name', host.name, 'avatar_url', host.avatar_url, 'rating', host_rank.rating,
      'placements', host_rank.placement_matches_completed, 'ready', rules.host_ready, 'score', room.creator_score),
    'guest', CASE WHEN room.opponent_id IS NOT NULL THEN jsonb_build_object(
      'name', guest.name, 'avatar_url', guest.avatar_url, 'rating', guest_rank.rating,
      'placements', guest_rank.placement_matches_completed, 'ready', rules.guest_ready, 'score', room.opponent_score) END,
    'you_won', room.winner_id = player, 'draw', room.v3_state = 'completed' AND room.winner_id IS NULL,
    'you_agreed', CASE WHEN player = room.creator_id THEN rematch.host_agreed ELSE rematch.guest_agreed END,
    'opponent_agreed', CASE WHEN player = room.creator_id THEN rematch.guest_agreed ELSE rematch.host_agreed END,
    'rematch_available', room.v3_state = 'completed' AND room.opponent_id IS NOT NULL AND rematch.matched_at IS NULL
  )
  FROM public.battle_rooms AS room
  JOIN battle_v3.private_room_rules AS rules ON rules.room_id = room.id
  LEFT JOIN public.profiles AS host ON host.id = room.creator_id
  LEFT JOIN public.profiles AS guest ON guest.id = room.opponent_id
  LEFT JOIN battle_v3.player_ratings AS host_rank ON host_rank.user_id = room.creator_id
  LEFT JOIN battle_v3.player_ratings AS guest_rank ON guest_rank.user_id = room.opponent_id
  LEFT JOIN battle_v3.private_room_codes AS invite ON invite.room_id = room.id
    AND invite.invalidated_at IS NULL AND player = room.creator_id AND room.v3_state = 'private_room_waiting'
  LEFT JOIN battle_v3.private_rematches AS rematch ON rematch.room_id = room.id
  WHERE room.id = target_room_id AND player IN (room.creator_id, room.opponent_id);
$$;

CREATE FUNCTION battle_v3.assign_private_room_rules(
  target_room uuid, requested_count integer, requested_seconds integer, selected_subject uuid, avoid_questions uuid[]
)
RETURNS void LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  assigned uuid[];
  selected_subject_name text;
BEGIN
  IF requested_count IS NULL OR requested_count NOT IN (5, 10, 15, 20)
    OR requested_seconds IS NULL OR requested_seconds NOT IN (15, 30, 60) THEN
    RAISE EXCEPTION 'privateRoom.invalidSettings' USING ERRCODE = '22023';
  END IF;
  IF selected_subject IS NOT NULL THEN
    SELECT name INTO selected_subject_name FROM public.subjects WHERE id = selected_subject;
    IF NOT FOUND THEN RAISE EXCEPTION 'privateRoom.invalidSettings' USING ERRCODE = '22023'; END IF;
  END IF;

  SELECT ARRAY (
    SELECT candidate.id
    FROM (
      SELECT question.id, question.subject_id,
        question.id = ANY(avoid_questions) AS used_before,
        row_number() OVER (
          PARTITION BY question.subject_id ORDER BY (question.id = ANY(avoid_questions)), random()
        ) AS subject_order
      FROM public.questions AS question
      WHERE (selected_subject IS NULL OR question.subject_id = selected_subject)
        AND EXISTS (SELECT 1 FROM public.answer_choices WHERE question_id = question.id AND is_correct)
        AND EXISTS (SELECT 1 FROM public.answer_choices WHERE question_id = question.id AND NOT is_correct)
    ) AS candidate
    ORDER BY candidate.used_before, candidate.subject_id IS NULL, candidate.subject_order, random()
    LIMIT requested_count
  ) INTO assigned;

  IF cardinality(assigned) <> requested_count THEN
    RAISE EXCEPTION 'privateRoom.notEnoughQuestions' USING ERRCODE = '55000';
  END IF;

  INSERT INTO battle_v3.private_room_rules
    (room_id, question_count, seconds_per_question, subject_id, subject_name, question_ids, previous_questions, waiting_until)
  VALUES (target_room, requested_count, requested_seconds, selected_subject, selected_subject_name,
    assigned, avoid_questions, clock_timestamp() + interval '10 minutes')
  ON CONFLICT (room_id) DO UPDATE SET
    version = gen_random_uuid(), question_count = EXCLUDED.question_count,
    seconds_per_question = EXCLUDED.seconds_per_question, subject_id = EXCLUDED.subject_id,
    subject_name = EXCLUDED.subject_name, question_ids = EXCLUDED.question_ids,
    host_ready = false, guest_ready = false;
END;
$$;

CREATE FUNCTION battle_v3.new_private_room(
  host uuid, guest uuid, requested_count integer, requested_seconds integer, selected_subject uuid, avoid_questions uuid[]
)
RETURNS uuid LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  new_id uuid;
BEGIN
  INSERT INTO public.battle_rooms (creator_id, status, v3_mode, v3_state)
  VALUES (host, 'v3', 'private', 'private_room_waiting')
  RETURNING id INTO new_id;

  PERFORM battle_v3.assign_private_room_rules(new_id, requested_count, requested_seconds, selected_subject, avoid_questions);

  IF guest IS NOT NULL THEN
    UPDATE public.battle_rooms SET opponent_id = guest, v3_state = 'ready' WHERE id = new_id;
    UPDATE battle_v3.private_room_rules SET waiting_until = NULL WHERE room_id = new_id;
  END IF;
  DELETE FROM public.battle_matchmaking_queue WHERE user_id IN (host, guest);
  DELETE FROM battle_v3.ranked_requeue_requests WHERE user_id IN (host, guest);
  RETURN new_id;
END;
$$;

CREATE FUNCTION battle_v3.issue_private_invite(target_room uuid, expires_at timestamptz)
RETURNS text LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  random_bytes bytea;
  code text;
  attempt integer;
BEGIN
  IF expires_at <= clock_timestamp() THEN RAISE EXCEPTION 'privateRoom.closed' USING ERRCODE = '55000'; END IF;

  UPDATE battle_v3.private_room_codes SET invalidated_at = clock_timestamp()
  WHERE room_id = target_room AND invalidated_at IS NULL;

  FOR attempt IN 1..16 LOOP
    random_bytes := battle_v3.private_random_bytes(6);
    SELECT string_agg(substr(alphabet, 1 + get_byte(random_bytes, position) % 32, 1), '' ORDER BY position)
    INTO code FROM generate_series(0, 5) AS position;

    INSERT INTO battle_v3.private_room_codes (digest, room_id, expires_at)
    VALUES (battle_v3.private_code_digest(code), target_room, expires_at)
    ON CONFLICT (digest) DO NOTHING;

    IF FOUND THEN RETURN code; END IF;
  END LOOP;
  RAISE EXCEPTION 'privateRoom.unavailable' USING ERRCODE = '55000';
END;
$$;

CREATE FUNCTION public.get_private_room(target_room_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  player uuid := auth.uid();
  room_id uuid := target_room_id;
BEGIN
  IF player IS NULL THEN RAISE EXCEPTION 'privateRoom.unavailable' USING ERRCODE = '42501'; END IF;
  PERFORM battle_v3.lock_matchmaking();
  PERFORM battle_v3.expire_private_rooms(clock_timestamp());

  IF room_id IS NULL THEN
    SELECT room.id INTO room_id
    FROM public.battle_rooms AS room JOIN battle_v3.private_room_rules AS rules ON rules.room_id = room.id
    LEFT JOIN battle_v3.private_rematches AS rematch ON rematch.room_id = room.id
    WHERE room.v3_mode = 'private' AND player IN (room.creator_id, room.opponent_id)
      AND (room.v3_state NOT IN ('completed', 'cancelled', 'expired', 'forfeited')
        OR (room.v3_state = 'completed' AND room.opponent_id IS NOT NULL AND rematch.matched_at IS NULL))
    ORDER BY (room.v3_state <> 'completed') DESC, coalesce(room.completed_at, room.created_at) DESC
    LIMIT 1;
  END IF;
  RETURN battle_v3.private_room_view(room_id, player);
END;
$$;

CREATE FUNCTION public.create_private_room(question_count integer, seconds_per_question integer, subject_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  player uuid := auth.uid();
  new_room_id uuid;
  code text;
BEGIN
  IF player IS NULL THEN RAISE EXCEPTION 'privateRoom.unavailable' USING ERRCODE = '42501'; END IF;
  PERFORM battle_v3.lock_matchmaking();
  PERFORM battle_v3.expire_private_rooms(clock_timestamp());
  PERFORM battle_v3.require_private_admission(player);
  new_room_id := battle_v3.new_private_room(player, NULL, question_count, seconds_per_question, subject_id, ARRAY[]::uuid[]);
  code := battle_v3.issue_private_invite(new_room_id, (SELECT waiting_until FROM battle_v3.private_room_rules WHERE room_id = new_room_id));
  RETURN jsonb_build_object('room', battle_v3.private_room_view(new_room_id, player), 'code', code);
END;
$$;

CREATE FUNCTION public.regenerate_private_room_code(target_room_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  room public.battle_rooms;
  code text;
BEGIN
  PERFORM battle_v3.lock_matchmaking();
  PERFORM battle_v3.expire_private_rooms(clock_timestamp());
  room := battle_v3.private_room_for_viewer(target_room_id, true);
  IF room.v3_state <> 'private_room_waiting' THEN RAISE EXCEPTION 'privateRoom.closed' USING ERRCODE = '55000'; END IF;

  code := battle_v3.issue_private_invite(room.id, (SELECT waiting_until FROM battle_v3.private_room_rules WHERE room_id = room.id));
  RETURN jsonb_build_object('room', battle_v3.private_room_view(room.id, auth.uid()), 'code', code);
END;
$$;

CREATE FUNCTION public.join_private_room(invitation_code text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  player uuid := auth.uid();
  code text := btrim(invitation_code);
  checked_at timestamptz;
  room public.battle_rooms;
  attempts battle_v3.private_join_attempts;
BEGIN
  IF player IS NULL THEN RAISE EXCEPTION 'privateRoom.unavailable' USING ERRCODE = '42501'; END IF;
  PERFORM battle_v3.lock_matchmaking();
  checked_at := clock_timestamp();
  PERFORM battle_v3.expire_private_rooms(checked_at);
  PERFORM battle_v3.require_private_admission(player);

  SELECT * INTO attempts FROM battle_v3.private_join_attempts WHERE user_id = player;
  IF attempts.failures >= 5 AND attempts.window_started_at > checked_at - interval '1 minute' THEN
    RETURN jsonb_build_object('error', 'rateLimited',
      'retry_after_seconds', ceil(extract(epoch FROM attempts.window_started_at + interval '1 minute' - checked_at)));
  END IF;

  IF code COLLATE "C" ~ '^[A-HJ-NP-Za-hj-np-z2-9]{6}$' THEN
    SELECT battle.* INTO room
    FROM battle_v3.private_room_codes AS invite JOIN public.battle_rooms AS battle ON battle.id = invite.room_id
    WHERE invite.digest = battle_v3.private_code_digest(upper(code COLLATE "C")) AND invite.invalidated_at IS NULL
      AND invite.expires_at > checked_at AND battle.v3_state = 'private_room_waiting'
      AND battle.creator_id <> player AND battle.opponent_id IS NULL
    FOR UPDATE OF battle;
  END IF;

  IF room.id IS NULL THEN
    INSERT INTO battle_v3.private_join_attempts (user_id, window_started_at, failures) VALUES (player, checked_at, 1)
    ON CONFLICT (user_id) DO UPDATE SET
      window_started_at = CASE WHEN private_join_attempts.window_started_at <= checked_at - interval '1 minute'
        THEN checked_at ELSE private_join_attempts.window_started_at END,
      failures = CASE WHEN private_join_attempts.window_started_at <= checked_at - interval '1 minute'
        THEN 1 ELSE private_join_attempts.failures + 1 END;
    RETURN jsonb_build_object('error', 'invalidCode');
  END IF;

  UPDATE public.battle_rooms SET opponent_id = player, v3_state = 'ready' WHERE id = room.id;
  UPDATE battle_v3.private_room_rules SET waiting_until = NULL WHERE room_id = room.id;
  DELETE FROM public.battle_matchmaking_queue WHERE user_id = player;
  DELETE FROM battle_v3.ranked_requeue_requests WHERE user_id = player;
  RETURN jsonb_build_object('room', battle_v3.private_room_view(room.id, player));
END;
$$;

CREATE FUNCTION public.update_private_room(
  target_room_id uuid, expected_version uuid, question_count integer, seconds_per_question integer, subject_id uuid
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  room public.battle_rooms;
  rules battle_v3.private_room_rules;
BEGIN
  PERFORM battle_v3.lock_matchmaking();
  PERFORM battle_v3.expire_private_rooms(clock_timestamp());
  room := battle_v3.private_room_for_viewer(target_room_id, true);
  IF room.v3_state NOT IN ('private_room_waiting', 'ready') THEN RAISE EXCEPTION 'privateRoom.closed' USING ERRCODE = '55000'; END IF;
  SELECT * INTO STRICT rules FROM battle_v3.private_room_rules WHERE room_id = room.id;
  IF rules.version IS DISTINCT FROM expected_version THEN RAISE EXCEPTION 'privateRoom.settingsChanged' USING ERRCODE = '55000'; END IF;

  IF (rules.question_count, rules.seconds_per_question, rules.subject_id) IS DISTINCT FROM
    (update_private_room.question_count, update_private_room.seconds_per_question, update_private_room.subject_id) THEN
    PERFORM battle_v3.assign_private_room_rules(room.id, question_count, seconds_per_question, subject_id, rules.previous_questions);
  END IF;
  RETURN battle_v3.private_room_view(room.id, auth.uid());
END;
$$;

CREATE FUNCTION public.set_private_room_ready(target_room_id uuid, expected_version uuid, player_ready boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  room public.battle_rooms;
BEGIN
  PERFORM battle_v3.lock_matchmaking();
  room := battle_v3.private_room_for_viewer(target_room_id);
  IF room.v3_state <> 'ready' THEN RAISE EXCEPTION 'privateRoom.closed' USING ERRCODE = '55000'; END IF;
  IF player_ready IS NULL THEN RAISE EXCEPTION 'privateRoom.invalidSettings' USING ERRCODE = '22023'; END IF;

  UPDATE battle_v3.private_room_rules SET
    host_ready = CASE WHEN auth.uid() = room.creator_id THEN player_ready ELSE host_ready END,
    guest_ready = CASE WHEN auth.uid() = room.opponent_id THEN player_ready ELSE guest_ready END
  WHERE room_id = room.id AND version = expected_version;
  IF NOT FOUND THEN RAISE EXCEPTION 'privateRoom.settingsChanged' USING ERRCODE = '55000'; END IF;
  RETURN battle_v3.private_room_view(room.id, auth.uid());
END;
$$;

CREATE FUNCTION public.start_private_room(target_room_id uuid, expected_version uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  room public.battle_rooms;
  rules battle_v3.private_room_rules;
BEGIN
  PERFORM battle_v3.lock_matchmaking();
  room := battle_v3.private_room_for_viewer(target_room_id, true);
  IF room.v3_state IN ('countdown', 'active', 'round_results') THEN RETURN battle_v3.private_room_view(room.id, auth.uid()); END IF;
  IF room.v3_state NOT IN ('private_room_waiting', 'ready') THEN RAISE EXCEPTION 'privateRoom.closed' USING ERRCODE = '55000'; END IF;
  IF NOT EXISTS (SELECT 1 FROM battle_v3.settings WHERE singleton AND enabled) THEN
    RAISE EXCEPTION 'privateRoom.unavailable' USING ERRCODE = '55000';
  END IF;
  SELECT * INTO STRICT rules FROM battle_v3.private_room_rules WHERE room_id = room.id;
  IF rules.version IS DISTINCT FROM expected_version THEN RAISE EXCEPTION 'privateRoom.settingsChanged' USING ERRCODE = '55000'; END IF;
  IF room.opponent_id IS NULL OR NOT rules.host_ready OR NOT rules.guest_ready THEN
    RAISE EXCEPTION 'privateRoom.readyRequired' USING ERRCODE = '55000';
  END IF;

  IF (SELECT count(*) FROM public.questions AS question WHERE question.id = ANY(rules.question_ids)
    AND (rules.subject_id IS NULL OR question.subject_id = rules.subject_id)
    AND EXISTS (SELECT 1 FROM public.answer_choices WHERE question_id = question.id AND is_correct)
    AND EXISTS (SELECT 1 FROM public.answer_choices WHERE question_id = question.id AND NOT is_correct)
  ) <> rules.question_count THEN
    PERFORM battle_v3.assign_private_room_rules(room.id, rules.question_count, rules.seconds_per_question, rules.subject_id,
      rules.previous_questions);
    UPDATE battle_v3.private_room_rules SET host_ready = true, guest_ready = true WHERE room_id = room.id;
  END IF;

  UPDATE public.battle_rooms SET v3_state = 'countdown' WHERE id = room.id;
  UPDATE public.battle_rooms SET v3_state = 'active', started_at = clock_timestamp() WHERE id = room.id;
  RETURN battle_v3.private_room_view(room.id, auth.uid());
END;
$$;

CREATE FUNCTION battle_v3.reset_private_room_guest(target_room uuid)
RETURNS void LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  UPDATE public.battle_rooms SET v3_state = 'private_room_waiting', opponent_id = NULL WHERE id = target_room;
  UPDATE battle_v3.private_room_rules SET waiting_until = clock_timestamp() + interval '10 minutes',
    version = gen_random_uuid(), host_ready = false, guest_ready = false
  WHERE room_id = target_room;
END;
$$;

CREATE FUNCTION public.leave_private_room(target_room_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  room public.battle_rooms;
BEGIN
  PERFORM battle_v3.lock_matchmaking();
  PERFORM battle_v3.expire_private_rooms(clock_timestamp());
  room := battle_v3.private_room_for_viewer(target_room_id);

  IF room.v3_state IN ('expired', 'cancelled') THEN RETURN; END IF;
  IF room.v3_state NOT IN ('private_room_waiting', 'ready') THEN RAISE EXCEPTION 'privateRoom.alreadyStarted' USING ERRCODE = '55000'; END IF;
  IF auth.uid() = room.creator_id THEN
    UPDATE public.battle_rooms SET v3_state = 'cancelled' WHERE id = room.id;
    UPDATE battle_v3.private_room_rules SET waiting_until = NULL WHERE room_id = room.id;
  ELSE
    PERFORM battle_v3.reset_private_room_guest(room.id);
  END IF;
END;
$$;

-- The existing account-deletion foreign key clears the guest from battle_rooms.
CREATE FUNCTION battle_v3.release_deleted_private_guest()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM battle_v3.private_room_rules WHERE room_id = NEW.id) THEN
    IF NEW.v3_state = 'ready' THEN
      PERFORM battle_v3.reset_private_room_guest(NEW.id);
    ELSIF NEW.v3_state IN ('countdown', 'active', 'round_results') THEN
      UPDATE public.battle_rooms SET v3_state = 'cancelled' WHERE id = NEW.id;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER release_deleted_private_guest
  AFTER UPDATE OF opponent_id ON public.battle_rooms FOR EACH ROW
  WHEN (OLD.v3_mode = 'private' AND OLD.opponent_id IS NOT NULL AND NEW.opponent_id IS NULL AND OLD.v3_state = NEW.v3_state)
  EXECUTE FUNCTION battle_v3.release_deleted_private_guest();

CREATE FUNCTION public.respond_private_rematch(target_room_id uuid, accept_rematch boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  player uuid := auth.uid();
  room public.battle_rooms;
  rules battle_v3.private_room_rules;
  vote battle_v3.private_rematches;
  new_id uuid;
BEGIN
  PERFORM battle_v3.lock_matchmaking();
  PERFORM battle_v3.expire_private_rooms(clock_timestamp());
  room := battle_v3.private_room_for_viewer(target_room_id);
  IF room.v3_state <> 'completed' OR room.opponent_id IS NULL OR accept_rematch IS NULL THEN
    RAISE EXCEPTION 'privateRoom.unavailable' USING ERRCODE = '55000';
  END IF;

  SELECT * INTO vote FROM battle_v3.private_rematches WHERE room_id = room.id;
  IF vote.matched_at IS NOT NULL THEN
    RETURN battle_v3.private_room_view(coalesce(vote.new_room_id, room.id), player);
  END IF;

  INSERT INTO battle_v3.private_rematches (room_id, host_agreed, guest_agreed)
  VALUES (room.id, CASE WHEN player = room.creator_id THEN accept_rematch END,
    CASE WHEN player = room.opponent_id THEN accept_rematch END)
  ON CONFLICT (room_id) DO UPDATE SET
    host_agreed = coalesce(EXCLUDED.host_agreed, private_rematches.host_agreed),
    guest_agreed = coalesce(EXCLUDED.guest_agreed, private_rematches.guest_agreed)
  RETURNING * INTO vote;

  IF vote.host_agreed AND vote.guest_agreed THEN
    PERFORM battle_v3.require_private_admission(room.creator_id);
    PERFORM battle_v3.require_private_admission(room.opponent_id);
    SELECT * INTO STRICT rules FROM battle_v3.private_room_rules WHERE room_id = room.id;
    new_id := battle_v3.new_private_room(room.creator_id, room.opponent_id,
      rules.question_count, rules.seconds_per_question, rules.subject_id, rules.question_ids);
    UPDATE battle_v3.private_rematches SET new_room_id = new_id, matched_at = clock_timestamp() WHERE room_id = room.id;
    RETURN battle_v3.private_room_view(new_id, player);
  END IF;
  RETURN battle_v3.private_room_view(room.id, player);
END;
$$;

REVOKE EXECUTE ON FUNCTION battle_v3.private_random_bytes(integer), battle_v3.private_code_hmac(text, bytea),
  battle_v3.private_code_digest(text), battle_v3.invalidate_private_invite(), battle_v3.expire_private_rooms(timestamptz),
  battle_v3.require_private_admission(uuid), battle_v3.private_room_for_viewer(uuid, boolean),
  battle_v3.private_room_view(uuid, uuid), battle_v3.assign_private_room_rules(uuid, integer, integer, uuid, uuid[]),
  battle_v3.new_private_room(uuid, uuid, integer, integer, uuid, uuid[]), battle_v3.issue_private_invite(uuid, timestamptz),
  battle_v3.reset_private_room_guest(uuid), battle_v3.release_deleted_private_guest(),
  public.get_private_room(uuid), public.create_private_room(integer, integer, uuid), public.regenerate_private_room_code(uuid),
  public.join_private_room(text), public.update_private_room(uuid, uuid, integer, integer, uuid),
  public.set_private_room_ready(uuid, uuid, boolean), public.start_private_room(uuid, uuid), public.leave_private_room(uuid),
  public.respond_private_rematch(uuid, boolean) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.get_private_room(uuid), public.create_private_room(integer, integer, uuid),
  public.regenerate_private_room_code(uuid), public.join_private_room(text), public.update_private_room(uuid, uuid, integer, integer, uuid),
  public.set_private_room_ready(uuid, uuid, boolean), public.start_private_room(uuid, uuid), public.leave_private_room(uuid),
  public.respond_private_rematch(uuid, boolean) TO authenticated;

COMMIT;
