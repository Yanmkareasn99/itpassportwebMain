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
RETURNS uuid LANGUAGE sql IMMUTABLE AS $$ SELECT md5('security-player-' || number)::uuid $$;

CREATE FUNCTION pg_temp.sign_in(number integer)
RETURNS void LANGUAGE sql AS $$ SELECT set_config('request.jwt.claim.sub', pg_temp.player(number)::text, true) $$;

INSERT INTO auth.users (id, email)
SELECT pg_temp.player(number), 'security-' || number || '@example.test' FROM generate_series(1, 8) AS number;
INSERT INTO public.profile_points (user_id, balance)
SELECT pg_temp.player(number), 200 FROM generate_series(1, 8) AS number
ON CONFLICT (user_id) DO UPDATE SET balance = EXCLUDED.balance;

INSERT INTO public.questions (question_text) SELECT 'Security question ' || number FROM generate_series(1, 7) AS number;
INSERT INTO public.answer_choices (question_id, choice_text, is_correct, sort_order)
SELECT id, text, correct, source_order FROM public.questions CROSS JOIN (VALUES
  ('Correct', true, 0), ('Incorrect', false, 1)
) AS choices(text, correct, source_order);

UPDATE battle_v3.settings SET enabled = true;

SELECT pg_temp.assert_true(NOT pg_catalog.has_schema_privilege('authenticated', 'battle_v3', 'USAGE'),
  'the internal battle schema is closed to app users');
SELECT pg_temp.assert_true(NOT EXISTS (
  SELECT 1 FROM pg_catalog.pg_class AS relation JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = relation.relnamespace
  WHERE namespace.nspname = 'battle_v3' AND relation.relkind = 'r'
    AND (NOT relation.relrowsecurity OR pg_catalog.has_table_privilege('authenticated', relation.oid, 'SELECT,INSERT,UPDATE,DELETE'))
), 'every internal table has RLS and no authenticated data access');
SELECT pg_temp.assert_true(NOT EXISTS (
  SELECT 1 FROM pg_catalog.pg_proc AS routine JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = routine.pronamespace
  WHERE namespace.nspname = 'public' AND routine.prosecdef
    AND routine.proname ~ '(battle|ranked|private_room|player_rating|daily_login|adjust_user_points)'
    AND (pg_catalog.has_function_privilege('anon', routine.oid, 'EXECUTE')
      OR array_position(routine.proconfig, 'search_path=""') IS NULL)
), 'battle and wallet security definers have pinned search paths and no anonymous execution');
SELECT pg_temp.assert_true(NOT pg_catalog.has_function_privilege('authenticated', 'public.recover_online_battles(integer)', 'EXECUTE')
  AND pg_catalog.has_function_privilege('service_role', 'public.recover_online_battles(integer)', 'EXECUTE'),
  'recovery runs only under the service role');
SELECT pg_temp.assert_true((SELECT array_agg(tablename::text) = ARRAY['battle_round_signals']
  FROM pg_catalog.pg_publication_tables WHERE pubname = 'supabase_realtime'
    AND (schemaname = 'battle_v3' OR tablename IN ('battle_rooms', 'battle_answers', 'battle_round_signals',
      'battle_matchmaking_queue', 'profile_points', 'point_ledger', 'point_settings'))),
  'the battle publication carries only refresh signals');

DO $$
DECLARE
  invitation jsonb;
  private_match uuid;
  legacy_match uuid;
  unfunded_match uuid;
  invalid_match uuid;
  question uuid;
  correct_choice uuid;
  other_choice uuid;
  legacy_result public.battle_rooms;
BEGIN
  PERFORM pg_temp.sign_in(3);
  SET LOCAL ROLE authenticated;
  invitation := public.create_private_room(5,30,NULL);
  private_match := (invitation->'room'->>'room_id')::uuid;
  RESET ROLE;

  -- Reproduce the earlier host debit, which had no room ID, and a waiting row with no debit.
  PERFORM public.adjust_user_points(pg_temp.player(5), -10, 'battle_wager_lock');
  SELECT id INTO question FROM public.questions ORDER BY id LIMIT 1;
  SELECT id INTO correct_choice FROM public.answer_choices WHERE question_id = question AND is_correct;
  SELECT id INTO other_choice FROM public.answer_choices WHERE question_id <> question LIMIT 1;
  INSERT INTO public.battle_rooms (creator_id, wager_points, question_ids)
  VALUES (pg_temp.player(5), 10, ARRAY[question]) RETURNING id INTO legacy_match;
  INSERT INTO public.battle_rooms (creator_id, wager_points, question_ids)
  VALUES (pg_temp.player(7), 100, ARRAY[question]) RETURNING id INTO unfunded_match;
  INSERT INTO public.battle_rooms (creator_id, opponent_id, status, wager_points, question_ids)
  VALUES (pg_temp.player(7), pg_temp.player(7), 'active', 25, ARRAY[question]) RETURNING id INTO invalid_match;
  PERFORM public.adjust_user_points(pg_temp.player(7), -25, 'battle_wager_lock', jsonb_build_object('room_id', invalid_match));

  PERFORM pg_temp.sign_in(6);
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.assert_true(EXISTS (SELECT 1 FROM public.battle_rooms WHERE id = legacy_match)
    AND NOT EXISTS (SELECT 1 FROM public.battle_rooms WHERE id = private_match), 'legacy discovery excludes private V3 rooms');
  PERFORM pg_temp.expect_error(format('SELECT public.join_battle_room(%L)', unfunded_match), '55000');
  PERFORM pg_temp.assert_true((public.join_battle_room(legacy_match)).status = 'active', 'older funded rooms can still join');
  PERFORM pg_temp.expect_error(format('SELECT public.complete_battle_room(%L)', legacy_match), '55000');
  PERFORM pg_temp.expect_error(format('SELECT public.submit_battle_answer(%L,%L,%L)', legacy_match, question, other_choice), '22023');
  PERFORM public.submit_battle_answer(legacy_match, question, NULL);
  PERFORM pg_temp.expect_error('UPDATE public.profile_points SET balance = 999999', '42501');
  PERFORM pg_temp.expect_error('INSERT INTO public.point_ledger (delta) VALUES (1000)', '42501');
  PERFORM pg_temp.expect_error('UPDATE public.battle_rooms SET creator_score = 999', '42501');
  PERFORM pg_temp.expect_error('INSERT INTO public.battle_rooms DEFAULT VALUES', '42501');
  PERFORM pg_temp.expect_error('UPDATE public.battle_answers SET is_correct = true', '42501');
  PERFORM pg_temp.expect_error('TRUNCATE public.battle_matchmaking_queue', '42501');
  PERFORM pg_temp.expect_error('SELECT * FROM battle_v3.private_room_codes', '42501');
  PERFORM pg_temp.expect_error('SELECT public.adjust_user_points(auth.uid(), 1000, ''test'')', '42501');
  PERFORM pg_temp.expect_error(format('SELECT public.settle_battle_abandonment(%L,false)', legacy_match), '42501');
  PERFORM pg_temp.assert_true((SELECT count(*) = 1 FROM public.profile_points)
    AND NOT EXISTS (SELECT 1 FROM public.point_ledger WHERE user_id <> auth.uid()), 'wallet and ledger reads are caller-scoped');
  PERFORM pg_temp.assert_true((SELECT revision > 1 AND signal_id <> match_id FROM public.battle_round_signals WHERE match_id = legacy_match),
    'legacy changes emit a signal with an independent primary key');
  RESET ROLE;

  PERFORM pg_temp.sign_in(7);
  SET LOCAL ROLE authenticated;
  PERFORM public.cancel_battle_room(unfunded_match);
  PERFORM pg_temp.assert_true((SELECT balance = 175 FROM public.profile_points WHERE user_id = auth.uid()),
    'unfunded historical rooms cannot create a refund');
  PERFORM public.leave_active_battle_room(invalid_match);
  PERFORM public.abandon_active_battle_room(invalid_match);
  PERFORM public.abandon_active_battle_room(invalid_match);
  PERFORM pg_temp.assert_true((SELECT balance = 200 FROM public.profile_points WHERE user_id = auth.uid()),
    'a single historical reservation is refunded only once');
  PERFORM pg_temp.assert_true(NOT EXISTS (SELECT 1 FROM public.battle_rooms WHERE id = legacy_match)
    AND NOT EXISTS (SELECT 1 FROM public.battle_answers WHERE room_id = legacy_match)
    AND NOT EXISTS (SELECT 1 FROM public.battle_round_signals WHERE match_id = legacy_match),
    'a third party cannot read an active legacy match');
  PERFORM pg_temp.expect_error(format('SELECT public.complete_battle_room(%L)', legacy_match), '42501');
  PERFORM pg_temp.expect_error(format('SELECT public.get_online_battle_round(%L)', private_match), '42501');
  PERFORM pg_temp.expect_error(format('SELECT public.complete_battle_room(%L)', private_match), '42501');
  PERFORM pg_temp.assert_true(public.get_private_room(private_match) IS NULL, 'a third party sees no private room or code');
  RESET ROLE;

  PERFORM pg_temp.sign_in(5);
  SET LOCAL ROLE authenticated;
  PERFORM public.submit_battle_answer(legacy_match, question, correct_choice);
  legacy_result := public.complete_battle_room(legacy_match);
  PERFORM pg_temp.assert_true(legacy_result.status = 'completed' AND legacy_result.winner_id = auth.uid(),
    'legitimate legacy settlement uses saved answers');
  PERFORM public.complete_battle_room(legacy_match);
  PERFORM pg_temp.assert_true((SELECT balance = 210 FROM public.profile_points WHERE user_id = auth.uid())
    AND (SELECT count(*) = 1 FROM public.point_ledger WHERE reason = 'battle_win_payout'), 'legacy retries pay only once');
  PERFORM pg_temp.assert_true((SELECT outcome = 'win' AND rating_delta IS NULL FROM public.get_battle_history('legacy') WHERE match_id = legacy_match),
    'legacy results are labeled and never assigned RP');
  RESET ROLE;

  PERFORM pg_temp.sign_in(7);
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.expect_error(format('SELECT public.rejoin_active_battle_room(%L)', legacy_match), '42501');
  PERFORM pg_temp.expect_error(format('SELECT public.abandon_active_battle_room(%L)', legacy_match), '42501');
  PERFORM pg_temp.assert_true(NOT EXISTS (SELECT 1 FROM public.get_battle_history() WHERE match_id = legacy_match),
    'history excludes other players’ results');
  RESET ROLE;
END;
$$;

CREATE FUNCTION pg_temp.fail_second_ranked_credit()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT count(*) FROM public.point_ledger
    WHERE reason IN ('ranked_wager_refund', 'ranked_wager_win') AND metadata->>'match_id' = NEW.metadata->>'match_id') = 2 THEN
    RAISE EXCEPTION 'Injected late settlement failure' USING ERRCODE = 'P0011';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER inject_second_ranked_credit_failure AFTER INSERT ON public.point_ledger
  FOR EACH ROW WHEN (NEW.reason IN ('ranked_wager_refund', 'ranked_wager_win'))
  EXECUTE FUNCTION pg_temp.fail_second_ranked_credit();

DO $$
DECLARE
  ranked_match uuid;
  question uuid;
  correct_choice uuid;
  wrong_choice uuid;
  finished jsonb;
BEGIN
  PERFORM pg_temp.sign_in(1);
  SET LOCAL ROLE authenticated;
  PERFORM public.find_ranked_match();
  PERFORM pg_temp.sign_in(2);
  ranked_match := (public.find_ranked_match()->'offer'->>'match_id')::uuid;
  PERFORM public.respond_to_ranked_offer(ranked_match, true);
  PERFORM pg_temp.sign_in(1);
  PERFORM public.respond_to_ranked_offer(ranked_match, true);
  PERFORM pg_temp.expect_error(format('SELECT public.complete_battle_room(%L)', ranked_match), '42501');
  RESET ROLE;

  PERFORM pg_temp.expect_error(format('UPDATE battle_v3.ranked_match_rules SET seconds_per_question = 30 WHERE match_id = %L', ranked_match), '55000');
  PERFORM pg_temp.expect_error(format('UPDATE battle_v3.ranked_wager_offers SET base_wager = 0 WHERE match_id = %L', ranked_match), '55000');
  PERFORM pg_temp.assert_true((SELECT count(*) = 2 FROM battle_v3.ranked_match_slots WHERE match_id = ranked_match),
    'both ranked participants own exactly one slot');
  UPDATE public.battle_rooms SET started_at = clock_timestamp() - interval '129 seconds' WHERE id = ranked_match;
  UPDATE battle_v3.rounds SET starts_at = clock_timestamp() - interval '129 seconds', deadline_at = clock_timestamp() - interval '99 seconds'
  WHERE match_id = ranked_match AND round_number = 1;
  UPDATE battle_v3.round_matches SET creator_seen_at = clock_timestamp(), opponent_seen_at = clock_timestamp() WHERE match_id = ranked_match;
  SELECT question_token INTO question FROM battle_v3.rounds WHERE match_id = ranked_match AND round_number = 5;
  SELECT choice_token INTO correct_choice FROM battle_v3.round_choices WHERE match_id = ranked_match AND round_number = 5 AND is_correct;
  SELECT choice_token INTO wrong_choice FROM battle_v3.round_choices WHERE match_id = ranked_match AND round_number = 5 AND NOT is_correct;

  SET LOCAL ROLE authenticated;
  PERFORM public.submit_online_battle_round_answer(ranked_match, question, correct_choice);
  PERFORM pg_temp.sign_in(2);
  PERFORM public.submit_online_battle_round_answer(ranked_match, question, wrong_choice);
  PERFORM pg_temp.sign_in(8);
  PERFORM pg_temp.expect_error(format('SELECT public.get_online_battle_round(%L)', ranked_match), '42501');
  PERFORM pg_temp.assert_true(NOT EXISTS (SELECT 1 FROM public.battle_round_signals WHERE match_id = ranked_match),
    'a third party sees no ranked signal');
  RESET ROLE;

  PERFORM pg_temp.expect_error(format('UPDATE public.battle_rooms SET v3_state = ''completed'', creator_score = 99 WHERE id = %L', ranked_match), '23514');
  UPDATE battle_v3.rounds SET advance_at = locked_at + interval '1 microsecond'
  WHERE match_id = ranked_match AND round_number = 5;

  PERFORM pg_temp.sign_in(1);
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.expect_error(format('SELECT public.get_online_battle_round(%L)', ranked_match), 'P0011');
  RESET ROLE;
  PERFORM pg_temp.assert_true((SELECT v3_state = 'round_results' FROM public.battle_rooms WHERE id = ranked_match)
    AND (SELECT settled_at IS NULL FROM battle_v3.ranked_wager_offers WHERE match_id = ranked_match)
    AND (SELECT count(*) = 2 FROM battle_v3.ranked_match_slots WHERE match_id = ranked_match)
    AND (SELECT count(*) = 2 FROM battle_v3.battle_escrow WHERE match_id = ranked_match AND released_at IS NULL)
    AND (SELECT count(*) = 2 FROM battle_v3.player_ratings WHERE user_id IN (pg_temp.player(1),pg_temp.player(2)) AND matches_played = 0)
    AND (SELECT count(*) = 2 FROM public.profile_points WHERE user_id IN (pg_temp.player(1),pg_temp.player(2)) AND balance = 150)
    AND NOT EXISTS (SELECT 1 FROM battle_v3.rating_history WHERE match_id = ranked_match)
    AND NOT EXISTS (SELECT 1 FROM public.point_ledger WHERE metadata->>'match_id' = ranked_match::text AND delta > 0),
    'a failure after the second credit rolls back both players, history, escrow and the settlement marker');

  DROP TRIGGER inject_second_ranked_credit_failure ON public.point_ledger;
  SET LOCAL ROLE authenticated;
  finished := public.get_online_battle_round(ranked_match);
  PERFORM pg_temp.assert_true(finished->>'outcome' = 'win' AND finished->>'state' = 'completed',
    'retry settles the authoritative result');
  PERFORM pg_temp.assert_true((SELECT outcome = 'win' AND rating_delta > 0 AND coin_delta = 50
    FROM public.get_battle_history('ranked') WHERE match_id = ranked_match), 'the caller can read their own ranked result');
  PERFORM pg_temp.sign_in(2);
  PERFORM pg_temp.assert_true(public.get_online_battle_round(ranked_match)->>'outcome' = 'loss',
    'the opponent receives their saved result');
  RESET ROLE;

  PERFORM pg_temp.assert_true((SELECT settled_at IS NOT NULL FROM battle_v3.ranked_wager_offers WHERE match_id = ranked_match)
    AND (SELECT count(*) = 2 FROM battle_v3.rating_history WHERE match_id = ranked_match)
    AND (SELECT count(*) = 2 FROM public.point_ledger WHERE metadata->>'match_id' = ranked_match::text AND delta > 0)
    AND NOT EXISTS (SELECT 1 FROM battle_v3.ranked_match_slots WHERE match_id = ranked_match),
    'a repeated settlement leaves one marker and one result for each player');
END;
$$;

UPDATE battle_v3.player_ratings SET rating = 1200, highest_rating = 1200, wins = 2, losses = 2, draws = 1,
  matches_played = 5, placement_matches_completed = 5, last_ranked_match_at = now()
WHERE user_id IN (pg_temp.player(5), pg_temp.player(6));
SET LOCAL ROLE authenticated;
SELECT pg_temp.assert_true((SELECT count(*) = 2 AND bool_and(rating = 1200 AND matches_played = 5)
  FROM public.get_ranked_leaderboard()), 'leaderboard includes only placed players');
SELECT pg_temp.assert_true((SELECT ranking_position = 2 AND user_id = greatest(pg_temp.player(5), pg_temp.player(6))
  AND NOT to_jsonb(entry) ?| ARRAY['email','student_id','class_name'] FROM public.get_ranked_leaderboard(1,1) AS entry),
  'leaderboard tie ordering is stable across pages and excludes personal details');
RESET ROLE;

SET LOCAL ROLE anon;
SELECT pg_temp.expect_error('SELECT * FROM public.get_ranked_leaderboard()', '42501');
SELECT pg_temp.expect_error('SELECT * FROM public.get_battle_history()', '42501');
SELECT pg_temp.expect_error('SELECT * FROM public.battle_round_signals', '42501');
RESET ROLE;

ROLLBACK;
