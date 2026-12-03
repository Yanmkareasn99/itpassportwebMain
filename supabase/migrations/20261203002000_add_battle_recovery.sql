BEGIN;

ALTER TABLE battle_v3.settings
  ADD COLUMN presence_timeout_seconds integer NOT NULL DEFAULT 15 CHECK (presence_timeout_seconds BETWEEN 6 AND 120),
  ADD COLUMN reconnect_grace_seconds integer NOT NULL DEFAULT 60 CHECK (reconnect_grace_seconds BETWEEN 10 AND 300);

ALTER TABLE battle_v3.round_matches
  ADD COLUMN creator_seen_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  ADD COLUMN opponent_seen_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  ADD COLUMN presence_timeout_seconds integer NOT NULL DEFAULT 15 CHECK (presence_timeout_seconds BETWEEN 6 AND 120),
  ADD COLUMN reconnect_grace_seconds integer NOT NULL DEFAULT 60 CHECK (reconnect_grace_seconds BETWEEN 10 AND 300),
  ADD COLUMN last_recovery_at timestamptz,
  ADD COLUMN termination_reason text CHECK (termination_reason IN
    ('surrender', 'prestart_cancelled', 'disconnect_forfeit', 'both_disconnected', 'server_failure')),
  ADD COLUMN termination_actor uuid REFERENCES auth.users(id) ON DELETE SET NULL;

CREATE INDEX online_battle_recovery_rooms_idx ON public.battle_rooms (id)
  WHERE v3_state IN ('countdown', 'active', 'round_results');
CREATE INDEX ranked_escrow_unreleased_idx ON battle_v3.battle_escrow (match_id) WHERE released_at IS NULL;

CREATE TABLE battle_v3.battle_recovery_incidents (
  match_id uuid NOT NULL,
  operation text NOT NULL CHECK (operation IN ('rounds', 'escrow', 'server_failure', 'admissions')),
  first_seen_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  last_seen_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  occurrences integer NOT NULL DEFAULT 1,
  sql_state text,
  detail text NOT NULL,
  PRIMARY KEY (match_id, operation)
);

ALTER TABLE battle_v3.battle_recovery_incidents ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON battle_v3.battle_recovery_incidents FROM PUBLIC, anon, authenticated;

CREATE FUNCTION battle_v3.snapshot_reconnect_settings()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  SELECT settings.presence_timeout_seconds, settings.reconnect_grace_seconds
  INTO STRICT NEW.presence_timeout_seconds, NEW.reconnect_grace_seconds
  FROM battle_v3.settings WHERE singleton;
  RETURN NEW;
END;
$$;

CREATE TRIGGER snapshot_reconnect_settings
  BEFORE INSERT ON battle_v3.round_matches FOR EACH ROW EXECUTE FUNCTION battle_v3.snapshot_reconnect_settings();

CREATE FUNCTION battle_v3.online_presence(match_id uuid, activation_at timestamptz)
RETURNS TABLE (creator_missing_at timestamptz, opponent_missing_at timestamptz,
  creator_due_at timestamptz, opponent_due_at timestamptz)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT missing.creator_at, missing.opponent_at, missing.creator_at + missing.grace, missing.opponent_at + missing.grace
  FROM battle_v3.round_matches AS match
  CROSS JOIN LATERAL (
    SELECT greatest(match.creator_seen_at, activation_at) + make_interval(secs => match.presence_timeout_seconds),
      greatest(match.opponent_seen_at, activation_at) + make_interval(secs => match.presence_timeout_seconds),
      make_interval(secs => match.reconnect_grace_seconds)
  ) AS missing(creator_at, opponent_at, grace)
  WHERE match.match_id = online_presence.match_id;
$$;

CREATE FUNCTION battle_v3.locked_final_advance_time(room public.battle_rooms)
RETURNS timestamptz LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT round.advance_at
  FROM battle_v3.round_matches AS match
  JOIN battle_v3.rounds AS round ON (round.match_id, round.round_number) = (match.match_id, match.current_round)
  WHERE room.v3_state = 'round_results' AND match.match_id = room.id
    AND match.current_round = match.question_count AND round.locked_at IS NOT NULL;
$$;

CREATE FUNCTION battle_v3.terminate_online_battle(room public.battle_rooms, reason text, actor uuid)
RETURNS public.battle_rooms LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  final_advance timestamptz;
  win_by_forfeit boolean := reason IN ('surrender', 'disconnect_forfeit');
BEGIN
  IF room.v3_state NOT IN ('countdown', 'active', 'round_results') THEN RETURN room; END IF;

  final_advance := battle_v3.locked_final_advance_time(room);
  IF final_advance IS NOT NULL THEN
    RETURN battle_v3.advance_battle_schedule(room, final_advance);
  END IF;

  UPDATE battle_v3.round_matches SET termination_reason = reason, termination_actor = actor WHERE match_id = room.id;
  UPDATE public.battle_rooms SET v3_state = CASE WHEN win_by_forfeit THEN 'forfeited'::battle_v3.room_state ELSE 'cancelled' END,
    winner_id = CASE WHEN win_by_forfeit THEN CASE WHEN actor = room.creator_id THEN room.opponent_id ELSE room.creator_id END END
  WHERE id = room.id RETURNING * INTO room;
  UPDATE public.battle_round_signals SET revision = revision + 1 WHERE match_id = room.id;
  RETURN room;
END;
$$;

ALTER FUNCTION battle_v3.advance_online_battle(public.battle_rooms, timestamptz) RENAME TO advance_battle_schedule;

-- Caller holds the room lock. Process the server schedule only up to the first
-- applicable disconnect outcome, so a late worker cannot change the winner.
CREATE FUNCTION battle_v3.advance_online_battle(room public.battle_rooms, checked_at timestamptz)
RETURNS public.battle_rooms LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  presence record;
  first_due timestamptz;
  second_due timestamptz;
  other_missing timestamptz;
  first_missing_player uuid;
  resolution_at timestamptz;
  resolution_reason text;
BEGIN
  IF room.v3_state NOT IN ('countdown', 'active', 'round_results') THEN RETURN room; END IF;

  SELECT * INTO STRICT presence FROM battle_v3.online_presence(room.id, room.started_at);
  IF presence.creator_due_at <= presence.opponent_due_at THEN
    first_due := presence.creator_due_at;
    second_due := presence.opponent_due_at;
    other_missing := presence.opponent_missing_at;
    first_missing_player := room.creator_id;
  ELSE
    first_due := presence.opponent_due_at;
    second_due := presence.creator_due_at;
    other_missing := presence.creator_missing_at;
    first_missing_player := room.opponent_id;
  END IF;

  IF first_due <= checked_at THEN
    IF other_missing > first_due THEN
      resolution_at := first_due;
      resolution_reason := 'disconnect_forfeit';
    ELSIF second_due <= checked_at THEN
      resolution_at := second_due;
      resolution_reason := 'both_disconnected';
      first_missing_player := NULL;
    END IF;
  END IF;

  room := battle_v3.advance_battle_schedule(room, coalesce(resolution_at, checked_at));
  IF resolution_reason IS NOT NULL THEN
    room := battle_v3.terminate_online_battle(room, resolution_reason, first_missing_player);
  END IF;
  RETURN room;
END;
$$;

-- A fresh request only renews the caller's own heartbeat. If they return in
-- time while the other participant is already overdue, adjudicate at return.
CREATE FUNCTION battle_v3.advance_for_online_participant(room public.battle_rooms, player uuid, checked_at timestamptz)
RETURNS public.battle_rooms LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  presence record;
  is_creator boolean := player = room.creator_id;
  own_seen timestamptz;
  own_missing timestamptz;
  own_due timestamptz;
  other_due timestamptz;
  due_forfeit boolean;
BEGIN
  room := battle_v3.advance_online_battle(room, checked_at);
  IF room.v3_state NOT IN ('countdown', 'active', 'round_results') THEN RETURN room; END IF;

  SELECT * INTO STRICT presence FROM battle_v3.online_presence(room.id, room.started_at);
  SELECT CASE WHEN is_creator THEN creator_seen_at ELSE opponent_seen_at END
  INTO STRICT own_seen FROM battle_v3.round_matches WHERE match_id = room.id;
  own_missing := CASE WHEN is_creator THEN presence.creator_missing_at ELSE presence.opponent_missing_at END;
  own_due := CASE WHEN is_creator THEN presence.creator_due_at ELSE presence.opponent_due_at END;
  other_due := CASE WHEN is_creator THEN presence.opponent_due_at ELSE presence.creator_due_at END;

  IF checked_at < own_due AND (checked_at >= own_missing OR own_seen <= checked_at - interval '5 seconds') THEN
    UPDATE battle_v3.round_matches SET
      creator_seen_at = CASE WHEN is_creator THEN checked_at ELSE creator_seen_at END,
      opponent_seen_at = CASE WHEN is_creator THEN opponent_seen_at ELSE checked_at END
    WHERE match_id = room.id;

    due_forfeit := other_due <= checked_at;
    IF due_forfeit THEN
      room := battle_v3.terminate_online_battle(room, 'disconnect_forfeit',
        CASE WHEN is_creator THEN room.opponent_id ELSE room.creator_id END);
    ELSIF checked_at >= own_missing THEN
      UPDATE public.battle_round_signals SET revision = revision + 1 WHERE match_id = room.id;
    END IF;
  END IF;
  RETURN room;
END;
$$;

CREATE FUNCTION battle_v3.has_expired_online_reconnect(room public.battle_rooms, player uuid, checked_at timestamptz)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT checked_at >= CASE WHEN player = room.creator_id THEN creator_due_at ELSE opponent_due_at END
  FROM battle_v3.online_presence(room.id, room.started_at);
$$;

ALTER FUNCTION battle_v3.online_battle_view(public.battle_rooms, uuid, text, timestamptz) RENAME TO online_battle_round_payload;

CREATE FUNCTION battle_v3.online_battle_view(room public.battle_rooms, viewer uuid, requested_language text, checked_at timestamptz)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT battle_v3.online_battle_round_payload(room, viewer, requested_language, checked_at) ||
    jsonb_build_object('termination_reason', match.termination_reason,
      'you_reconnect_by', CASE WHEN room.v3_state IN ('countdown', 'active', 'round_results') AND checked_at >= sides.you_missing
        THEN sides.you_due END,
      'opponent_reconnect_by', CASE WHEN room.v3_state IN ('countdown', 'active', 'round_results') AND checked_at >= sides.opponent_missing
        THEN sides.opponent_due END)
  FROM battle_v3.round_matches AS match
  CROSS JOIN battle_v3.online_presence(room.id, room.started_at) AS presence
  CROSS JOIN LATERAL (
    SELECT CASE WHEN viewer = room.creator_id THEN presence.creator_missing_at ELSE presence.opponent_missing_at END,
      CASE WHEN viewer = room.creator_id THEN presence.creator_due_at ELSE presence.opponent_due_at END,
      CASE WHEN viewer = room.creator_id THEN presence.opponent_missing_at ELSE presence.creator_missing_at END,
      CASE WHEN viewer = room.creator_id THEN presence.opponent_due_at ELSE presence.creator_due_at END
  ) AS sides(you_missing, you_due, opponent_missing, opponent_due)
  WHERE match.match_id = room.id;
$$;

CREATE FUNCTION public.get_active_online_battle()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('match_id', room.id, 'mode', room.v3_mode)
  FROM public.battle_rooms AS room JOIN battle_v3.round_matches AS match ON match.match_id = room.id
  WHERE auth.uid() IN (room.creator_id, room.opponent_id) AND room.v3_state IN ('countdown', 'active', 'round_results')
  ORDER BY room.started_at DESC NULLS LAST, room.id
  LIMIT 1;
$$;

CREATE FUNCTION battle_v3.surrender_managed_battle(room public.battle_rooms, player uuid, checked_at timestamptz)
RETURNS public.battle_rooms LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  room := battle_v3.advance_online_battle(room, checked_at);
  IF room.v3_state NOT IN ('countdown', 'active', 'round_results') THEN RETURN room; END IF;

  IF room.started_at > checked_at THEN
    RETURN battle_v3.terminate_online_battle(room, 'prestart_cancelled', player);
  END IF;
  RETURN battle_v3.terminate_online_battle(room, 'surrender', player);
END;
$$;

CREATE FUNCTION public.surrender_online_battle(target_match_id uuid, allow_forfeit boolean, display_language text DEFAULT 'ja')
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  player uuid := auth.uid();
  room public.battle_rooms;
  checked_at timestamptz;
  reply_error text;
BEGIN
  room := battle_v3.lock_online_battle(target_match_id, player);
  checked_at := clock_timestamp();
  room := battle_v3.advance_for_online_participant(room, player, checked_at);

  IF room.v3_state IN ('countdown', 'active', 'round_results') THEN
    IF battle_v3.locked_final_advance_time(room) IS NOT NULL THEN
      room := battle_v3.terminate_online_battle(room, 'surrender', player);
    ELSIF NOT coalesce(allow_forfeit, false) AND room.started_at <= checked_at THEN
      reply_error := 'battleStarted';
    ELSE
      room := battle_v3.surrender_managed_battle(room, player, checked_at);
    END IF;
  END IF;
  RETURN jsonb_build_object('error', reply_error, 'battle', battle_v3.online_battle_view(room, player, display_language, checked_at));
END;
$$;

CREATE FUNCTION battle_v3.adjudicate_managed_battle_before_account_delete()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  room public.battle_rooms;
BEGIN
  FOR room IN SELECT battle.* FROM public.battle_rooms AS battle
    JOIN battle_v3.round_matches AS match ON match.match_id = battle.id
    WHERE OLD.id IN (battle.creator_id, battle.opponent_id) AND battle.v3_state IN ('countdown', 'active', 'round_results')
    FOR UPDATE OF battle
  LOOP
    PERFORM battle_v3.surrender_managed_battle(room, OLD.id, clock_timestamp());
  END LOOP;
  RETURN OLD;
END;
$$;

CREATE TRIGGER adjudicate_managed_battle_before_account_delete
  BEFORE DELETE ON auth.users FOR EACH ROW EXECUTE FUNCTION battle_v3.adjudicate_managed_battle_before_account_delete();



CREATE FUNCTION battle_v3.record_battle_recovery_incident(target_match uuid, task text, state text, problem text)
RETURNS void LANGUAGE sql SET search_path = '' AS $$
  INSERT INTO battle_v3.battle_recovery_incidents (match_id, operation, sql_state, detail)
  VALUES (target_match, task, state, problem)
  ON CONFLICT (match_id, operation) DO UPDATE SET
    last_seen_at = clock_timestamp(), occurrences = battle_recovery_incidents.occurrences + 1,
    sql_state = EXCLUDED.sql_state, detail = EXCLUDED.detail;
$$;

CREATE FUNCTION battle_v3.online_engine_failure(room public.battle_rooms)
RETURNS text LANGUAGE plpgsql STABLE SET search_path = '' AS $$
DECLARE
  match_rules battle_v3.round_matches;
  current_snapshot battle_v3.rounds;
BEGIN
  SELECT * INTO STRICT match_rules FROM battle_v3.round_matches WHERE match_id = room.id;
  SELECT * INTO current_snapshot FROM battle_v3.rounds
  WHERE match_id = room.id AND round_number = match_rules.current_round;

  IF NOT FOUND OR current_snapshot.starts_at IS NULL OR current_snapshot.deadline_at IS NULL
    OR (room.v3_state = 'round_results' AND current_snapshot.advance_at IS NULL) THEN
    RETURN 'The active round schedule is missing or incomplete';
  END IF;

  IF (SELECT count(*) FROM battle_v3.rounds WHERE match_id = room.id) <> match_rules.question_count THEN
    RETURN 'The saved round count does not match the match rules';
  END IF;

  IF EXISTS (
    SELECT 1 FROM battle_v3.rounds AS round
    WHERE match_id = room.id AND round_number >= match_rules.current_round AND locked_at IS NULL
      AND (NOT EXISTS (SELECT 1 FROM battle_v3.round_choices AS choice
        WHERE (choice.match_id, choice.round_number) = (round.match_id, round.round_number) AND choice.is_correct)
      OR NOT EXISTS (SELECT 1 FROM battle_v3.round_choices AS choice
        WHERE (choice.match_id, choice.round_number) = (round.match_id, round.round_number) AND NOT choice.is_correct))
  ) THEN RETURN 'A pending round is missing its saved grading choices'; END IF;

  RETURN NULL;
END;
$$;

-- Recover only previously authorized reservations with a known terminal outcome.
-- The debit and any earlier credit must match the original escrow row.
CREATE FUNCTION battle_v3.recover_terminal_ranked_escrow(room public.battle_rooms)
RETURNS integer LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  hold battle_v3.battle_escrow;
  expected_recipient uuid;
  expected_reason text;
  other_amount integer;
  credit public.point_ledger;
  repaired integer := 0;
BEGIN
  IF room.v3_mode <> 'ranked' OR room.v3_state NOT IN ('completed', 'forfeited', 'cancelled', 'expired') THEN
    RAISE EXCEPTION 'Escrow recovery requires a terminal ranked outcome' USING ERRCODE = '55000';
  END IF;

  IF room.v3_state IN ('completed', 'forfeited') AND (
    room.opponent_id IS NULL OR (SELECT count(*) FROM battle_v3.battle_escrow
      WHERE match_id = room.id AND user_id IN (room.creator_id, room.opponent_id)) <> 2
  ) THEN RAISE EXCEPTION 'Escrow recovery has incomplete participant or hold evidence' USING ERRCODE = '55000'; END IF;

  -- Lock all wallets this match could credit in stable order, including a
  -- surviving hold when a cancelled room has lost its other participant.
  PERFORM 1 FROM public.profile_points AS wallet
  WHERE wallet.user_id IN (
    SELECT user_id FROM battle_v3.battle_escrow WHERE match_id = room.id
  ) ORDER BY wallet.user_id FOR UPDATE;

  SELECT amount INTO other_amount FROM battle_v3.battle_escrow WHERE match_id = room.id AND user_id <> room.winner_id;

  FOR hold IN SELECT * FROM battle_v3.battle_escrow WHERE match_id = room.id AND released_at IS NULL ORDER BY user_id
  LOOP
    expected_recipient := coalesce(room.winner_id, hold.user_id);
    expected_reason := CASE WHEN expected_recipient = hold.user_id THEN 'ranked_wager_refund' ELSE 'ranked_wager_win' END;

    IF hold.amount > 0 THEN
      IF NOT EXISTS (SELECT 1 FROM public.point_ledger
        WHERE user_id = hold.user_id AND reason = 'ranked_wager_lock'
          AND metadata->>'match_id' = room.id::text AND delta = -hold.amount) THEN
        RAISE EXCEPTION 'Escrow recovery could not verify the original wallet debit' USING ERRCODE = '55000';
      END IF;

      SELECT * INTO credit FROM public.point_ledger
      WHERE reason IN ('ranked_wager_win', 'ranked_wager_refund') AND metadata->>'match_id' = room.id::text
        AND metadata->>'escrow_user_id' = hold.user_id::text
      ORDER BY id LIMIT 1;
      IF FOUND THEN
        IF credit.user_id <> expected_recipient OR credit.reason <> expected_reason OR credit.delta <> hold.amount
          OR EXISTS (SELECT 1 FROM public.point_ledger
            WHERE reason IN ('ranked_wager_win', 'ranked_wager_refund') AND metadata->>'match_id' = room.id::text
              AND metadata->>'escrow_user_id' = hold.user_id::text AND id <> credit.id) THEN
          RAISE EXCEPTION 'Escrow recovery found inconsistent wallet credit evidence' USING ERRCODE = '55000';
        END IF;
      ELSE
        PERFORM public.adjust_user_points(expected_recipient, hold.amount, expected_reason,
          jsonb_build_object('match_id', room.id, 'escrow_user_id', hold.user_id));
      END IF;
    END IF;

    UPDATE battle_v3.battle_escrow SET released_at = coalesce(room.completed_at, clock_timestamp()), net_change = CASE
      WHEN room.winner_id IS NULL THEN 0 WHEN room.winner_id = hold.user_id THEN other_amount ELSE -hold.amount END
    WHERE match_id = room.id AND user_id = hold.user_id;
    repaired := repaired + 1;
  END LOOP;

  IF repaired > 0 THEN UPDATE public.battle_round_signals SET revision = revision + 1 WHERE match_id = room.id; END IF;
  RETURN repaired;
END;
$$;

CREATE FUNCTION public.recover_online_battles(batch_size integer DEFAULT 50)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  checked_at timestamptz := clock_timestamp();
  room public.battle_rooms;
  problem text;
  stale_seconds integer;
  admissions_swept boolean := false;
  examined integer := 0;
  released integer := 0;
  failures integer := 0;
BEGIN
  IF batch_size IS NULL OR batch_size NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'Recovery batch size must be between 1 and 200' USING ERRCODE = '22023';
  END IF;

  -- Overlapping invocations may skip a sweep. Per-room locks still protect
  -- progress and settlement from requests by connected players.
  IF NOT pg_try_advisory_xact_lock(hashtextextended('battle-recovery', 0)) THEN
    RETURN jsonb_build_object('skipped', TRUE);
  END IF;

  BEGIN
    IF pg_try_advisory_xact_lock(hashtextextended('battle-matchmaking', 0)) THEN
      SELECT queue_stale_seconds INTO STRICT stale_seconds FROM battle_v3.settings WHERE singleton;
      PERFORM battle_v3.expire_ranked_searches(checked_at, stale_seconds);
      PERFORM battle_v3.expire_private_rooms(checked_at);
      DELETE FROM public.battle_matchmaking_queue
      WHERE ranked_search_id IS NULL AND created_at <= checked_at - interval '15 minutes';
      admissions_swept := true;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    PERFORM battle_v3.record_battle_recovery_incident('00000000-0000-0000-0000-000000000000', 'admissions', SQLSTATE, SQLERRM);
    failures := failures + 1;
  END;

  FOR room IN
    SELECT battle.* FROM public.battle_rooms AS battle
    JOIN battle_v3.round_matches AS match ON match.match_id = battle.id
    LEFT JOIN battle_v3.rounds AS round ON (round.match_id, round.round_number) = (match.match_id, match.current_round)
    CROSS JOIN LATERAL battle_v3.online_presence(battle.id, battle.started_at) AS presence
    WHERE battle.v3_state IN ('countdown', 'active', 'round_results')
      AND (round.match_id IS NULL OR round.starts_at IS NULL
        OR (battle.v3_state = 'countdown' AND round.starts_at <= checked_at)
        OR (battle.v3_state = 'active' AND round.deadline_at <= checked_at)
        OR (battle.v3_state = 'round_results' AND (round.advance_at IS NULL OR round.advance_at <= checked_at))
        OR least(presence.creator_due_at, presence.opponent_due_at) <= checked_at)
    ORDER BY coalesce(match.last_recovery_at, battle.started_at, battle.created_at), battle.id
    LIMIT batch_size FOR UPDATE OF battle SKIP LOCKED
  LOOP
    examined := examined + 1;
    UPDATE battle_v3.round_matches SET last_recovery_at = checked_at WHERE match_id = room.id;
    BEGIN
      problem := battle_v3.online_engine_failure(room);
      IF problem IS NOT NULL THEN
        PERFORM battle_v3.terminate_online_battle(room, 'server_failure', NULL);
        PERFORM battle_v3.record_battle_recovery_incident(room.id, 'server_failure', NULL, problem);
      ELSE
        PERFORM battle_v3.advance_online_battle(room, checked_at);
      END IF;
    EXCEPTION WHEN OTHERS THEN
      -- Transient exceptions are recorded and retried. Only the structural
      -- checks above may change a match to a server-failure cancellation.
      PERFORM battle_v3.record_battle_recovery_incident(room.id, 'rounds', SQLSTATE, SQLERRM);
      failures := failures + 1;
    END;
  END LOOP;

  FOR room IN
    SELECT battle.* FROM public.battle_rooms AS battle
    LEFT JOIN battle_v3.battle_recovery_incidents AS incident ON incident.match_id = battle.id AND incident.operation = 'escrow'
    WHERE battle.v3_mode = 'ranked' AND battle.v3_state IN ('completed', 'forfeited', 'cancelled', 'expired')
      AND EXISTS (SELECT 1 FROM battle_v3.battle_escrow AS hold WHERE hold.match_id = battle.id AND hold.released_at IS NULL)
    ORDER BY coalesce(incident.last_seen_at, battle.completed_at), battle.id
    LIMIT batch_size FOR UPDATE OF battle SKIP LOCKED
  LOOP
    BEGIN
      released := released + battle_v3.recover_terminal_ranked_escrow(room);
    EXCEPTION WHEN OTHERS THEN
      PERFORM battle_v3.record_battle_recovery_incident(room.id, 'escrow', SQLSTATE, SQLERRM);
      failures := failures + 1;
    END;
  END LOOP;

  RETURN jsonb_build_object('admissions_swept', admissions_swept, 'matches_examined', examined,
    'escrow_released', released, 'errors', failures);
END;
$$;

REVOKE EXECUTE ON FUNCTION battle_v3.snapshot_reconnect_settings(), battle_v3.online_presence(uuid, timestamptz),
  battle_v3.locked_final_advance_time(public.battle_rooms),
  battle_v3.terminate_online_battle(public.battle_rooms, text, uuid),
  battle_v3.advance_online_battle(public.battle_rooms, timestamptz),
  battle_v3.advance_for_online_participant(public.battle_rooms, uuid, timestamptz),
  battle_v3.has_expired_online_reconnect(public.battle_rooms, uuid, timestamptz),
  battle_v3.online_battle_view(public.battle_rooms, uuid, text, timestamptz),
  battle_v3.surrender_managed_battle(public.battle_rooms, uuid, timestamptz),
  battle_v3.adjudicate_managed_battle_before_account_delete(),
  battle_v3.record_battle_recovery_incident(uuid, text, text, text),
  battle_v3.online_engine_failure(public.battle_rooms), battle_v3.recover_terminal_ranked_escrow(public.battle_rooms),
  public.get_active_online_battle(), public.surrender_online_battle(uuid, boolean, text),
  public.recover_online_battles(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_active_online_battle(), public.surrender_online_battle(uuid, boolean, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.recover_online_battles(integer) TO service_role;


CREATE OR REPLACE FUNCTION public.get_online_battle_round(target_match_id uuid, display_language text DEFAULT 'ja')
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  player uuid := auth.uid();
  room public.battle_rooms;
  checked_at timestamptz;
BEGIN
  room := battle_v3.lock_online_battle(target_match_id, player);
  checked_at := clock_timestamp();
  room := battle_v3.advance_for_online_participant(room, player, checked_at);
  RETURN battle_v3.online_battle_view(room, player, display_language, checked_at);
END;
$$;

CREATE OR REPLACE FUNCTION public.submit_online_battle_round_answer(
  target_match_id uuid, target_question uuid, selected_choice uuid, display_language text DEFAULT 'ja'
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  player uuid := auth.uid();
  room public.battle_rooms;
  candidate_round battle_v3.rounds;
  saved_answer battle_v3.round_answers;
  checked_at timestamptz;
  reply_error text;
BEGIN
  room := battle_v3.lock_online_battle(target_match_id, player);
  checked_at := clock_timestamp();
  room := battle_v3.advance_for_online_participant(room, player, checked_at);

  SELECT * INTO candidate_round FROM battle_v3.rounds
  WHERE match_id = target_match_id AND question_token = target_question;
  IF FOUND THEN
    SELECT * INTO saved_answer FROM battle_v3.round_answers
    WHERE match_id = room.id AND round_number = candidate_round.round_number AND user_id = player;
  END IF;

  IF saved_answer.choice_token IS NOT NULL THEN
    IF saved_answer.choice_token IS DISTINCT FROM selected_choice THEN reply_error := 'alreadyAnswered'; END IF;
  ELSIF room.v3_state IN ('countdown', 'active', 'round_results')
    AND battle_v3.has_expired_online_reconnect(room, player, checked_at) THEN
    reply_error := 'reconnectExpired';
  ELSIF candidate_round.deadline_at IS NOT NULL AND checked_at >= candidate_round.deadline_at THEN
    reply_error := 'deadlinePassed';
  ELSIF room.v3_state <> 'active' OR candidate_round.starts_at > checked_at THEN
    reply_error := 'roundClosed';
  ELSIF candidate_round.round_number IS DISTINCT FROM (
    SELECT current_round FROM battle_v3.round_matches WHERE match_id = room.id
  ) THEN
    reply_error := 'questionUnavailable';
  ELSIF NOT EXISTS (
    SELECT 1 FROM battle_v3.round_choices WHERE match_id = room.id
      AND round_number = candidate_round.round_number AND choice_token = selected_choice
  ) THEN
    reply_error := 'choiceUnavailable';
  ELSE
    checked_at := clock_timestamp();
    IF checked_at < candidate_round.deadline_at THEN
      INSERT INTO battle_v3.round_answers (match_id, round_number, user_id, choice_token, submitted_at)
      VALUES (room.id, candidate_round.round_number, player, selected_choice, checked_at)
      RETURNING * INTO saved_answer;
      UPDATE public.battle_round_signals SET revision = revision + 1 WHERE match_id = room.id;
    ELSE
      reply_error := 'deadlinePassed';
    END IF;
    room := battle_v3.advance_online_battle(room, checked_at);
  END IF;

  RETURN jsonb_build_object('error', reply_error,
    'receipt', CASE WHEN reply_error IS NULL THEN jsonb_build_object('question_id', target_question,
      'choice_id', saved_answer.choice_token, 'submitted_at', saved_answer.submitted_at) END,
    'battle', battle_v3.online_battle_view(room, player, display_language, checked_at));
END;
$$;
COMMIT;
