-- Run against an isolated database with the repository migrations applied.
BEGIN;

CREATE FUNCTION pg_temp.assert_true(condition boolean, description text)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF condition IS NOT TRUE THEN RAISE EXCEPTION 'Assertion failed: %', description; END IF;
END;
$$;

CREATE FUNCTION pg_temp.expect_error(command text, expected_message text, expected_state text)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE command;
  RAISE EXCEPTION 'Expected SQLSTATE %', expected_state USING ERRCODE = 'XX000';
EXCEPTION WHEN OTHERS THEN
  IF SQLSTATE <> expected_state OR (expected_message IS NOT NULL AND SQLERRM <> expected_message) THEN RAISE; END IF;
END;
$$;

CREATE FUNCTION pg_temp.player(number integer)
RETURNS uuid LANGUAGE sql IMMUTABLE AS $$ SELECT md5('private-player-' || number)::uuid $$;

CREATE FUNCTION pg_temp.subject(number integer)
RETURNS uuid LANGUAGE sql IMMUTABLE AS $$ SELECT md5('private-subject-' || number)::uuid $$;

CREATE FUNCTION pg_temp.sign_in(number integer)
RETURNS void LANGUAGE sql AS $$ SELECT set_config('request.jwt.claim.sub', pg_temp.player(number)::text, true) $$;

INSERT INTO auth.users (id, email)
SELECT pg_temp.player(number), 'private-' || number || '@example.test' FROM generate_series(1, 8) AS number;

INSERT INTO public.subjects (id, name)
SELECT pg_temp.subject(number), 'Private subject ' || number FROM generate_series(1, 2) AS number;

INSERT INTO public.questions (id, subject_id, question_text)
SELECT md5('private-question-' || subject || '-' || idx)::uuid, pg_temp.subject(subject), 'Private question ' || subject || '-' || idx
FROM generate_series(1, 2) AS subject CROSS JOIN generate_series(1, 20) AS idx;

INSERT INTO public.answer_choices (question_id, choice_text, is_correct)
SELECT id, 'Choice ' || correct, correct FROM public.questions CROSS JOIN (VALUES (true), (false)) AS choices(correct);

SELECT pg_temp.sign_in(1);
SELECT pg_temp.expect_error('SELECT public.create_private_room(5,30,NULL)', 'privateRoom.unavailable', '55000');
UPDATE battle_v3.settings SET enabled = true;
SELECT pg_temp.expect_error('SELECT public.create_private_room(7,30,NULL)', 'privateRoom.invalidSettings', '22023');
SELECT pg_temp.expect_error('SELECT public.create_private_room(5,45,NULL)', 'privateRoom.invalidSettings', '22023');
SELECT pg_temp.expect_error(format('SELECT public.create_private_room(5,30,%L)', pg_temp.subject(3)), 'privateRoom.invalidSettings', '22023');

DO $$
DECLARE
  created jsonb;
  snapshot jsonb;
  host_code text;
  old_code text;
  room_id uuid;
  settings_version uuid;
  previous_version uuid;
  original_deadline timestamptz;
  rematch_id uuid;
BEGIN
  created := public.create_private_room(5, 30, NULL);
  host_code := created->>'code';
  room_id := (created->'room'->>'room_id')::uuid;
  settings_version := (created->'room'->>'version')::uuid;
  PERFORM pg_temp.assert_true(host_code ~ '^[A-HJ-NP-Z2-9]{6}$' AND created->'room'->>'state' = 'private_room_waiting'
    AND created->'room'->>'is_host' = 'true', 'only creation returns a six-character host invite');
  SELECT min(invite.expires_at) INTO original_deadline FROM battle_v3.private_room_codes AS invite WHERE invite.room_id = (created->'room'->>'room_id')::uuid;
  PERFORM pg_temp.assert_true(original_deadline BETWEEN clock_timestamp() + interval '9 minutes 59 seconds' AND clock_timestamp() + interval '10 minutes',
    'a new waiting room gets a ten-minute server expiry');
  PERFORM pg_temp.assert_true((SELECT count(DISTINCT question.subject_id) = 2 FROM battle_v3.private_room_rules AS rules
    JOIN public.questions AS question ON question.id = ANY(rules.question_ids) WHERE rules.room_id = (created->'room'->>'room_id')::uuid),
    'mixed settings use available subjects');
  PERFORM pg_temp.assert_true(public.get_private_room()->>'invite_id' IS NOT NULL AND NOT (public.get_private_room() ? 'code'),
    'ordinary host reads expose only the code issue id');
  PERFORM pg_temp.assert_true(public.find_ranked_match()->>'status' = 'busy', 'an open private room blocks ranked admission');
  PERFORM pg_temp.expect_error('SELECT public.create_private_room(5,30,NULL)', 'privateRoom.busy', '55000');

  old_code := host_code;
  host_code := public.regenerate_private_room_code(room_id)->>'code';
  PERFORM pg_temp.assert_true(host_code <> old_code AND EXISTS (
    SELECT 1 FROM battle_v3.private_room_codes AS invite
    WHERE invite.digest = battle_v3.private_code_digest(old_code) AND invite.invalidated_at IS NOT NULL AND invite.expires_at = original_deadline
  ), 'code replacement invalidates the old keyed digest and retains the original waiting expiry');

  PERFORM pg_temp.sign_in(3);
  PERFORM pg_temp.assert_true(public.get_private_room(room_id) IS NULL, 'third parties cannot inspect the room');
  PERFORM pg_temp.expect_error(format('SELECT public.regenerate_private_room_code(%L)', room_id), 'privateRoom.unavailable', '42501');
  PERFORM pg_temp.assert_true(public.join_private_room(old_code)->>'error' = 'invalidCode', 'the replaced code cannot join');

  PERFORM pg_temp.sign_in(2);
  snapshot := public.join_private_room(' ' || lower(host_code) || ' ');
  PERFORM pg_temp.assert_true(snapshot->'room'->>'state' = 'ready' AND snapshot->'room'->>'is_host' = 'false'
    AND snapshot->'room'->>'invite_id' IS NULL AND NOT (snapshot ? 'code'), 'a case-insensitive join reveals no invitation data');
  PERFORM pg_temp.expect_error(format('SELECT public.regenerate_private_room_code(%L)', room_id), 'privateRoom.unavailable', '42501');
  PERFORM pg_temp.expect_error(format('SELECT public.start_private_room(%L,%L)', room_id, settings_version), 'privateRoom.unavailable', '42501');
  PERFORM pg_temp.expect_error(format('SELECT public.update_private_room(%L,%L,10,60,NULL)', room_id, settings_version), 'privateRoom.unavailable', '42501');

  PERFORM pg_temp.sign_in(3);
  PERFORM pg_temp.assert_true(public.join_private_room(host_code)->>'error' = 'invalidCode', 'successful join consumes the code');
  PERFORM pg_temp.sign_in(2);
  PERFORM public.set_private_room_ready(room_id, settings_version, true);
  PERFORM public.leave_private_room(room_id);
  PERFORM pg_temp.assert_true(public.get_private_room(room_id) IS NULL, 'a guest who left loses access to the room');

  PERFORM pg_temp.sign_in(1);
  snapshot := public.get_private_room();
  PERFORM pg_temp.assert_true(snapshot->>'state' = 'private_room_waiting' AND snapshot->>'guest' IS NULL
    AND snapshot->>'invite_id' IS NULL AND snapshot->'host'->>'ready' = 'false', 'a guest departure restores waiting and clears readiness');
  settings_version := (snapshot->>'version')::uuid;
  old_code := host_code;
  host_code := public.regenerate_private_room_code(room_id)->>'code';
  PERFORM pg_temp.assert_true(host_code <> old_code, 'a departing guest requires a replacement invitation');

  PERFORM pg_temp.sign_in(2);
  PERFORM public.join_private_room(host_code);
  PERFORM public.set_private_room_ready(room_id, settings_version, true);

  PERFORM pg_temp.sign_in(1);
  PERFORM pg_temp.expect_error(format('SELECT public.start_private_room(%L,%L)', room_id, settings_version), 'privateRoom.readyRequired', '55000');
  PERFORM public.set_private_room_ready(room_id, settings_version, true);
  snapshot := public.update_private_room(room_id, settings_version, 10, 60, pg_temp.subject(2));
  PERFORM pg_temp.assert_true(snapshot->'host'->>'ready' = 'false' AND snapshot->'guest'->>'ready' = 'false'
    AND snapshot->>'question_count' = '10' AND snapshot->>'seconds_per_question' = '60'
    AND snapshot->>'subject_id' = pg_temp.subject(2)::text, 'a host setting change resets both votes and applies the exact choices');
  previous_version := settings_version;
  settings_version := (snapshot->>'version')::uuid;
  PERFORM pg_temp.expect_error(format('SELECT public.set_private_room_ready(%L,%L,true)', room_id, previous_version),
    'privateRoom.settingsChanged', '55000');
  PERFORM public.set_private_room_ready(room_id, settings_version, true);
  PERFORM pg_temp.sign_in(2);
  PERFORM public.set_private_room_ready(room_id, settings_version, true);
  PERFORM pg_temp.sign_in(1);
  PERFORM pg_temp.assert_true(public.start_private_room(room_id, settings_version)->>'state' = 'countdown', 'the host can start after both players are ready');
  PERFORM pg_temp.assert_true(public.start_private_room(room_id, settings_version)->>'state' = 'countdown', 'start retries return the existing countdown');
  PERFORM pg_temp.expect_error(format('SELECT public.leave_private_room(%L)', room_id), 'privateRoom.alreadyStarted', '55000');

  UPDATE public.battle_rooms SET v3_state = 'active' WHERE id = room_id;
  UPDATE public.battle_rooms SET v3_state = 'round_results' WHERE id = room_id;
  UPDATE public.battle_rooms SET v3_state = 'completed' WHERE id = room_id;
  snapshot := public.respond_private_rematch(room_id, true);
  PERFORM pg_temp.assert_true(snapshot->>'state' = 'completed' AND snapshot->>'you_agreed' = 'true',
    'one rematch vote leaves the completed match in place');
  PERFORM pg_temp.sign_in(2);
  PERFORM pg_temp.assert_true(public.respond_private_rematch(room_id, false)->>'state' = 'completed', 'a decline does not create a rematch');
  snapshot := public.respond_private_rematch(room_id, true);
  rematch_id := (snapshot->>'room_id')::uuid;
  PERFORM pg_temp.assert_true(rematch_id IS DISTINCT FROM room_id AND snapshot->>'state' = 'ready'
    AND snapshot->'host'->>'ready' = 'false' AND snapshot->'guest'->>'ready' = 'false', 'bilateral consent opens a new room with fresh readiness');
  PERFORM pg_temp.assert_true((SELECT NOT (original.question_ids && replay.question_ids)
    FROM battle_v3.private_room_rules AS original CROSS JOIN battle_v3.private_room_rules AS replay
    WHERE original.room_id = (created->'room'->>'room_id')::uuid AND replay.room_id = rematch_id), 'rematches prefer fresh canonical questions');
  PERFORM pg_temp.assert_true(public.respond_private_rematch(room_id, true)->>'room_id' = rematch_id::text,
    'replayed votes cannot create another rematch');
  PERFORM pg_temp.assert_true(NOT EXISTS (SELECT 1 FROM public.point_ledger)
    AND NOT EXISTS (SELECT 1 FROM battle_v3.rating_history)
    AND NOT EXISTS (SELECT 1 FROM battle_v3.battle_escrow), 'private rooms have no match economy or rating effects');

  PERFORM pg_temp.sign_in(1);
  PERFORM public.leave_private_room(rematch_id);
  PERFORM pg_temp.sign_in(2);
  PERFORM pg_temp.assert_true(public.get_private_room(rematch_id)->>'state' = 'cancelled', 'host departure closes the lobby for both players');
END;
$$;

DO $$
DECLARE
  invite jsonb;
  invalid_attempt integer;
BEGIN
  PERFORM pg_temp.sign_in(5);
  invite := public.create_private_room(5, 15, NULL);

  PERFORM pg_temp.sign_in(6);
  FOR invalid_attempt IN 1..5 LOOP
    PERFORM pg_temp.assert_true(public.join_private_room('12345')->>'error' = 'invalidCode', 'malformed code attempts are counted');
  END LOOP;
  PERFORM pg_temp.assert_true(public.join_private_room(invite->>'code')->>'error' = 'rateLimited', 'five invalid requests temporarily block all attempts');
  UPDATE battle_v3.private_join_attempts SET window_started_at = clock_timestamp() - interval '61 seconds' WHERE user_id = pg_temp.player(6);
  PERFORM pg_temp.assert_true(public.join_private_room(invite->>'code')->'room'->>'state' = 'ready', 'the join throttle clears after the minute');
  DELETE FROM auth.users WHERE id = pg_temp.player(6);

  PERFORM pg_temp.sign_in(5);
  PERFORM pg_temp.assert_true(public.get_private_room()->>'state' = 'private_room_waiting', 'deleting a guest restores the host lobby');
  invite := public.regenerate_private_room_code((invite->'room'->>'room_id')::uuid);
  UPDATE battle_v3.private_room_rules SET waiting_until = clock_timestamp() - interval '1 second' WHERE room_id = (invite->'room'->>'room_id')::uuid;
  UPDATE battle_v3.private_room_codes SET expires_at = clock_timestamp() - interval '1 second' WHERE room_id = (invite->'room'->>'room_id')::uuid;
  PERFORM pg_temp.assert_true(public.find_ranked_match()->>'status' = 'searching', 'stale private rooms do not block the ranked queue');
  PERFORM pg_temp.assert_true(public.get_private_room((invite->'room'->>'room_id')::uuid)->>'state' = 'expired', 'expiry closes the waiting room');

  PERFORM pg_temp.sign_in(7);
  PERFORM pg_temp.assert_true(public.join_private_room(invite->>'code')->>'error' = 'invalidCode', 'expiry invalidates the invite without revealing the room');
END;
$$;

DO $$
DECLARE
  expired_offer uuid;
  created jsonb;
BEGIN
  INSERT INTO public.battle_rooms (creator_id, opponent_id, status, v3_mode, v3_state)
  VALUES (pg_temp.player(7), pg_temp.player(8), 'v3', 'ranked', 'awaiting_acceptance')
  RETURNING id INTO expired_offer;
  UPDATE battle_v3.ranked_wager_offers SET expires_at = clock_timestamp() - interval '1 second' WHERE match_id = expired_offer;
  PERFORM pg_temp.sign_in(8);
  created := public.create_private_room(5, 30, NULL);
  PERFORM pg_temp.assert_true(created->'room'->>'state' = 'private_room_waiting', 'an expired ranked offer cannot block private admission');
  PERFORM public.leave_private_room((created->'room'->>'room_id')::uuid);
END;
$$;

SET LOCAL ROLE authenticated;
SELECT pg_temp.sign_in(8);
SELECT pg_temp.expect_error('SELECT * FROM battle_v3.private_invite_secret', NULL, '42501');
SELECT pg_temp.expect_error('SELECT * FROM battle_v3.private_room_codes', NULL, '42501');
SELECT pg_temp.expect_error('SELECT * FROM battle_v3.private_room_rules', NULL, '42501');
SELECT pg_temp.assert_true(NOT EXISTS (SELECT 1 FROM public.battle_rooms WHERE v3_mode = 'private'), 'private rooms are invisible to public table reads');
SELECT pg_temp.assert_true(public.get_private_room() IS NULL, 'private room discovery is scoped to membership');
RESET ROLE;
SET LOCAL ROLE anon;
SELECT pg_temp.expect_error('SELECT public.join_private_room(''AAAAAA'')', NULL, '42501');
RESET ROLE;

ROLLBACK;
