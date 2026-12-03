-- Run against an isolated database with the repository migrations applied.
BEGIN;

CREATE FUNCTION pg_temp.assert_true(condition boolean, description text)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF condition IS NOT TRUE THEN RAISE EXCEPTION 'Assertion failed: %', description; END IF;
END;
$$;

CREATE FUNCTION pg_temp.expect_error(command text, expected_state text)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE command;
  RAISE EXCEPTION 'Expected SQLSTATE %', expected_state USING ERRCODE = 'XX000';
EXCEPTION WHEN OTHERS THEN
  IF SQLSTATE <> expected_state THEN RAISE; END IF;
END;
$$;

CREATE FUNCTION pg_temp.player(number integer)
RETURNS uuid LANGUAGE sql IMMUTABLE AS $$ SELECT md5('recover-player-' || number)::uuid $$;

CREATE FUNCTION pg_temp.sign_in(number integer)
RETURNS void LANGUAGE sql AS $$ SELECT set_config('request.jwt.claim.sub', pg_temp.player(number)::text, true) $$;

INSERT INTO auth.users (id, email)
SELECT pg_temp.player(number), 'recover-' || number || '@example.test' FROM generate_series(1, 24) AS number;
INSERT INTO public.profile_points (user_id, balance)
SELECT pg_temp.player(number), 200 FROM generate_series(1, 24) AS number
ON CONFLICT (user_id) DO UPDATE SET balance = EXCLUDED.balance;
INSERT INTO public.questions (question_text)
SELECT 'Recovery question ' || number FROM generate_series(1, 7) AS number;
INSERT INTO public.answer_choices (question_id, choice_text, is_correct)
SELECT id, label, correct FROM public.questions CROSS JOIN (VALUES ('Right', true), ('Wrong', false)) AS choices(label,correct);
UPDATE battle_v3.settings SET enabled = true;

CREATE FUNCTION pg_temp.offer(first integer, second integer)
RETURNS uuid LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_temp.sign_in(first);
  PERFORM public.find_ranked_match();
  PERFORM pg_temp.sign_in(second);
  RETURN (public.find_ranked_match()->'offer'->>'match_id')::uuid;
END;
$$;

CREATE FUNCTION pg_temp.ranked(first integer, second integer)
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE
  match uuid := pg_temp.offer(first, second);
BEGIN
  PERFORM public.respond_to_ranked_offer(match, true);
  PERFORM pg_temp.sign_in(first);
  PERFORM public.respond_to_ranked_offer(match, true);
  RETURN match;
END;
$$;

CREATE FUNCTION pg_temp.age_match(target uuid, seconds integer)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  activation timestamptz := clock_timestamp() - make_interval(secs => seconds);
BEGIN
  UPDATE public.battle_rooms SET started_at = activation WHERE id = target;
  UPDATE battle_v3.rounds SET starts_at = activation, deadline_at = activation + interval '30 seconds'
  WHERE match_id = target AND round_number = 1;
END;
$$;

-- Map elapsed heartbeats by identity because queue order can choose the creator.
CREATE FUNCTION pg_temp.set_presence(target uuid, first integer, first_ago integer, second_ago integer)
RETURNS void LANGUAGE sql AS $$
  UPDATE battle_v3.round_matches AS match SET
    creator_seen_at = clock_timestamp() - make_interval(secs => CASE WHEN room.creator_id = pg_temp.player(first) THEN first_ago ELSE second_ago END),
    opponent_seen_at = clock_timestamp() - make_interval(secs => CASE WHEN room.opponent_id = pg_temp.player(first) THEN first_ago ELSE second_ago END)
  FROM public.battle_rooms AS room WHERE match.match_id = target AND room.id = target;
$$;

DO $$
DECLARE
  match uuid := pg_temp.ranked(1, 2);
  snapshot jsonb;
BEGIN
  PERFORM pg_temp.age_match(match,40);
  PERFORM pg_temp.set_presence(match,1,21,0);
  PERFORM pg_temp.sign_in(2);
  PERFORM pg_temp.assert_true(public.get_active_online_battle()->>'match_id' = match::text, 'either member can discover the managed battle');
  snapshot := public.get_online_battle_round(match);
  PERFORM pg_temp.assert_true(snapshot->>'round_number' = '2' AND snapshot->>'opponent_reconnect_by' IS NOT NULL
    AND (snapshot->>'opponent_reconnect_by')::timestamptz > clock_timestamp() + interval '50 seconds',
    'round clocks advance while the other player has a sixty-second reconnect window');
  PERFORM pg_temp.sign_in(1);
  PERFORM pg_temp.assert_true(public.get_online_battle_round(match)->>'you_reconnect_by' IS NULL, 'timely reconnect restores the current round');
  PERFORM pg_temp.sign_in(2);
  PERFORM pg_temp.assert_true(public.get_online_battle_round(match)->>'opponent_reconnect_by' IS NULL, 'a reconnect clears the presence warning');
  PERFORM pg_temp.sign_in(7);
  PERFORM pg_temp.assert_true(public.get_active_online_battle() IS NULL, 'an unrelated account cannot discover the match');
  PERFORM pg_temp.expect_error(format('SELECT public.surrender_online_battle(%L,true)',match), '42501');
  PERFORM pg_temp.sign_in(2);
  snapshot := public.surrender_online_battle(match,true)->'battle';
  PERFORM pg_temp.assert_true(snapshot->>'state' = 'forfeited' AND snapshot->>'outcome' = 'loss'
    AND snapshot->>'termination_reason' = 'surrender' AND snapshot->>'net_rp' = '-16' AND snapshot->>'net_mc' = '-50',
    'intentional surrender settles the agreed rated loss');
  PERFORM pg_temp.assert_true(public.surrender_online_battle(match,true)->'battle'->>'state' = 'forfeited'
    AND (SELECT count(*) = 2 FROM battle_v3.rating_history WHERE match_id = match),
    'a repeated surrender is idempotent');
END;
$$;

DO $$
DECLARE
  match uuid := pg_temp.ranked(3, 4);
  snapshot jsonb;
  question uuid;
  choice uuid;
BEGIN
  PERFORM pg_temp.age_match(match,90);
  PERFORM pg_temp.set_presence(match,3,80,40);
  PERFORM pg_temp.sign_in(3);
  snapshot := public.get_online_battle_round(match);
  PERFORM pg_temp.assert_true(snapshot->>'state' = 'active' AND snapshot->>'you_reconnect_by' IS NOT NULL,
    'one expired absence waits when the other player still has a reconnect window');
  question := (snapshot->'question'->>'id')::uuid;
  SELECT choice_token INTO choice FROM battle_v3.round_choices WHERE match_id = match
    AND round_number = (snapshot->>'round_number')::integer AND is_correct;
  PERFORM pg_temp.assert_true(public.submit_online_battle_round_answer(match,question,choice)->>'error' = 'reconnectExpired',
    'an overdue participant cannot revive their heartbeat or submit');
  PERFORM pg_temp.sign_in(4);
  snapshot := public.get_online_battle_round(match);
  PERFORM pg_temp.assert_true(snapshot->>'state' = 'forfeited' AND snapshot->>'outcome' = 'win'
    AND snapshot->>'termination_reason' = 'disconnect_forfeit', 'a timely return wins when the other participant is overdue');
END;
$$;

DO $$
DECLARE
  mutual uuid := pg_temp.ranked(5, 6);
  single uuid := pg_temp.ranked(7, 8);
  snapshot jsonb;
BEGIN
  PERFORM pg_temp.age_match(mutual,95);
  PERFORM pg_temp.age_match(single,100);
  PERFORM pg_temp.set_presence(mutual,5,90,82);
  PERFORM pg_temp.set_presence(single,7,95,30);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM public.recover_online_battles();

  PERFORM pg_temp.sign_in(5);
  snapshot := public.get_online_battle_round(mutual);
  PERFORM pg_temp.assert_true(snapshot->>'state' = 'cancelled' AND snapshot->>'termination_reason' = 'both_disconnected'
    AND snapshot->>'net_mc' = '0'
    AND NOT EXISTS (SELECT 1 FROM battle_v3.rating_history WHERE match_id = mutual), 'both expired players receive a no-RP refund');
  PERFORM pg_temp.sign_in(8);
  snapshot := public.get_online_battle_round(single);
  PERFORM pg_temp.assert_true(snapshot->>'state' = 'forfeited' AND snapshot->>'outcome' = 'win',
    'a delayed worker adjudicates the first deadline before a later disconnect');
  PERFORM pg_temp.assert_true((SELECT count(*) = 2 FROM battle_v3.battle_escrow WHERE match_id = mutual AND released_at IS NOT NULL)
    AND (SELECT count(*) = 2 FROM battle_v3.rating_history WHERE match_id = single), 'unattended outcomes are settled once');
END;
$$;

DO $$
DECLARE
  cancelled uuid := pg_temp.ranked(9,10);
  boundary uuid := pg_temp.ranked(11,12);
  snapshot jsonb;
BEGIN
  PERFORM pg_temp.sign_in(9);
  snapshot := public.surrender_online_battle(cancelled,false)->'battle';
  PERFORM pg_temp.assert_true(snapshot->>'state' = 'cancelled' AND snapshot->>'termination_reason' = 'prestart_cancelled'
    AND NOT EXISTS (SELECT 1 FROM battle_v3.rating_history WHERE match_id = cancelled),
    'countdown cancellation returns reservations with no rating change');

  PERFORM pg_temp.age_match(boundary,1);
  PERFORM pg_temp.sign_in(11);
  snapshot := public.surrender_online_battle(boundary,false);
  PERFORM pg_temp.assert_true(snapshot->>'error' = 'battleStarted' AND snapshot->'battle'->>'state' = 'active',
    'a cancellation crossing the start boundary does not imply surrender consent');
  PERFORM public.surrender_online_battle(boundary,true);

  UPDATE battle_v3.battle_escrow SET released_at = NULL, net_change = NULL WHERE match_id = cancelled;
  DELETE FROM public.point_ledger WHERE user_id = pg_temp.player(10) AND reason = 'ranked_wager_refund' AND metadata->>'match_id' = cancelled::text;
  UPDATE public.profile_points SET balance = balance - 50 WHERE user_id = pg_temp.player(10);
  snapshot := public.recover_online_battles();
  PERFORM pg_temp.assert_true(snapshot->>'escrow_released' = '2'
    AND (SELECT count(*) = 2 FROM public.point_ledger WHERE reason = 'ranked_wager_refund' AND metadata->>'match_id' = cancelled::text)
    AND (SELECT count(*) = 2 FROM public.profile_points WHERE user_id IN (pg_temp.player(9),pg_temp.player(10)) AND balance = 200),
    'recovery restores a missing credit and recognizes a credit that already exists');
  PERFORM pg_temp.assert_true(public.recover_online_battles()->>'escrow_released' = '0', 'escrow recovery is idempotent');
END;
$$;

DO $$
DECLARE
  finished uuid := pg_temp.ranked(13, 14);
  failure uuid := pg_temp.ranked(15, 16);
  current_question uuid;
  right_choice uuid;
  wrong_choice uuid;
  snapshot jsonb;
BEGIN
  PERFORM pg_temp.age_match(finished,1);
  PERFORM pg_temp.sign_in(13);
  PERFORM public.get_online_battle_round(finished);
  UPDATE battle_v3.round_matches SET current_round = 5 WHERE match_id = finished;
  UPDATE battle_v3.rounds SET starts_at = clock_timestamp() - interval '1 second', deadline_at = clock_timestamp() + interval '29 seconds'
  WHERE match_id = finished AND round_number = 5 RETURNING question_token INTO current_question;
  SELECT choice_token INTO right_choice FROM battle_v3.round_choices WHERE match_id = finished AND round_number = 5 AND is_correct;
  SELECT choice_token INTO wrong_choice FROM battle_v3.round_choices WHERE match_id = finished AND round_number = 5 AND NOT is_correct;
  PERFORM public.submit_online_battle_round_answer(finished,current_question,right_choice);
  PERFORM pg_temp.sign_in(14);
  PERFORM public.submit_online_battle_round_answer(finished,current_question,wrong_choice);
  PERFORM pg_temp.sign_in(13);
  snapshot := public.surrender_online_battle(finished,true)->'battle';
  PERFORM pg_temp.assert_true(snapshot->>'state' = 'completed' AND snapshot->>'outcome' = 'win'
    AND snapshot->>'termination_reason' IS NULL, 'a locked final result wins over surrender during feedback');

  DELETE FROM battle_v3.rounds WHERE match_id = failure AND round_number = 1;
  PERFORM public.recover_online_battles();
  PERFORM pg_temp.sign_in(15);
  snapshot := public.get_online_battle_round(failure);
  PERFORM pg_temp.assert_true(snapshot->>'state' = 'cancelled' AND snapshot->>'termination_reason' = 'server_failure'
    AND snapshot->>'net_mc' = '0' AND snapshot->>'net_rp' IS NULL
    AND EXISTS (SELECT 1 FROM battle_v3.battle_recovery_incidents WHERE match_id = failure AND operation = 'server_failure'),
    'a verified missing server snapshot cancels the match and records its internal reason');
END;
$$;

DO $$
DECLARE
  offer uuid := pg_temp.offer(17,18);
  invitation uuid;
  running uuid := pg_temp.ranked(22,23);
BEGIN
  PERFORM pg_temp.sign_in(19);
  invitation := (public.create_private_room(5,15,NULL)->'room'->>'room_id')::uuid;
  UPDATE battle_v3.private_room_rules SET waiting_until = clock_timestamp() - interval '1 second' WHERE room_id = invitation;
  UPDATE battle_v3.ranked_wager_offers SET expires_at = clock_timestamp() - interval '1 second' WHERE match_id = offer;
  PERFORM pg_temp.sign_in(20);
  PERFORM public.find_ranked_match();
  UPDATE public.battle_matchmaking_queue SET heartbeat_at = clock_timestamp() - interval '25 seconds' WHERE user_id = pg_temp.player(20);
  PERFORM pg_temp.age_match(running,36);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  SET LOCAL ROLE service_role;
  PERFORM pg_temp.assert_true(public.recover_online_battles()->>'admissions_swept' = 'true', 'the authorized service sweeps without a user session');
  RESET ROLE;
  PERFORM pg_temp.assert_true((SELECT v3_state = 'expired' FROM public.battle_rooms WHERE id = invitation)
    AND (SELECT v3_state = 'expired' FROM public.battle_rooms WHERE id = offer)
    AND NOT EXISTS (SELECT 1 FROM public.battle_matchmaking_queue WHERE user_id = pg_temp.player(20))
    AND (SELECT current_round = 2 FROM battle_v3.round_matches WHERE match_id = running),
    'the scheduled path expires seats and advances a due round without either player polling');
END;
$$;

CREATE FUNCTION pg_temp.fail_recovery_once()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id::text = current_setting('battle.test_recovery_match', true)
    AND OLD.v3_state = 'countdown' AND NEW.v3_state = 'active' THEN
    RAISE EXCEPTION 'Recovery fixture transient failure' USING ERRCODE = '40001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER test_transient_recovery_failure BEFORE UPDATE OF v3_state ON public.battle_rooms
  FOR EACH ROW EXECUTE FUNCTION pg_temp.fail_recovery_once();

DO $$
DECLARE
  retry_match uuid := pg_temp.ranked(21, 24);
BEGIN
  PERFORM pg_temp.age_match(retry_match, 1);
  PERFORM set_config('battle.test_recovery_match', retry_match::text, true);
  PERFORM public.recover_online_battles();
  PERFORM pg_temp.assert_true((SELECT v3_state = 'countdown' FROM public.battle_rooms WHERE id = retry_match)
    AND EXISTS (SELECT 1 FROM battle_v3.battle_recovery_incidents
      WHERE match_id = retry_match AND operation = 'rounds' AND sql_state = '40001'),
    'transient SQL errors are logged without cancelling the match');
  PERFORM set_config('battle.test_recovery_match', '', true);
  PERFORM public.recover_online_battles();
  PERFORM pg_temp.assert_true((SELECT v3_state = 'active' FROM public.battle_rooms WHERE id = retry_match),
    'a later sweep retries the same work');
END;
$$;

DROP TRIGGER test_transient_recovery_failure ON public.battle_rooms;

SET LOCAL ROLE authenticated;
SELECT pg_temp.sign_in(24);
SELECT pg_temp.expect_error('SELECT public.recover_online_battles()', '42501');
SELECT pg_temp.expect_error('SELECT * FROM battle_v3.battle_recovery_incidents', '42501');
RESET ROLE;
SET LOCAL ROLE anon;
SELECT pg_temp.expect_error('SELECT public.get_active_online_battle()', '42501');
SELECT pg_temp.expect_error('SELECT public.recover_online_battles()', '42501');
RESET ROLE;

ROLLBACK;
