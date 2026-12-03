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
RETURNS uuid LANGUAGE sql IMMUTABLE AS $$ SELECT md5('queue-player-' || number)::uuid $$;

CREATE FUNCTION pg_temp.sign_in(number integer)
RETURNS void LANGUAGE sql AS $$ SELECT set_config('request.jwt.claim.sub', pg_temp.player(number)::text, true) $$;

INSERT INTO auth.users (id, email)
SELECT pg_temp.player(number), 'queue-' || number || '@example.test' FROM generate_series(1, 5) AS number;

INSERT INTO public.subjects (id, name)
SELECT md5('queue-subject-' || number)::uuid, 'Queue subject ' || number FROM generate_series(1, 3) AS number;

INSERT INTO public.questions (id, subject_id, question_text, difficulty)
SELECT md5('queue-question-' || subject || '-' || difficulty)::uuid, md5('queue-subject-' || subject)::uuid,
  'Queue question ' || subject || '-' || difficulty, difficulty
FROM generate_series(1, 3) AS subject CROSS JOIN generate_series(1, 5) AS difficulty;

INSERT INTO public.answer_choices (question_id, choice_text, is_correct)
SELECT id, 'Choice ' || correct, correct FROM public.questions CROSS JOIN (VALUES (true), (false)) AS choices(correct);

SELECT pg_temp.sign_in(1);
SELECT pg_temp.assert_true(public.find_ranked_match()->>'status' = 'unavailable', 'admission defaults to disabled');
UPDATE battle_v3.settings SET enabled = true;

SELECT pg_temp.assert_true((SELECT array_agg(battle_v3.ranked_search_range('2026-12-02 00:00:00+00',
  timestamptz '2026-12-02 00:00:00+00' + make_interval(secs => elapsed)) ORDER BY elapsed)
  FROM unnest(ARRAY[0, 9, 10, 19, 20, 39, 40, 60, 500]) AS elapsed)
  = ARRAY[100, 100, 200, 200, 300, 300, 400, 400, 400], 'every rating threshold is capped and exact');

INSERT INTO public.profile_points (user_id, balance) VALUES (pg_temp.player(1), 200), (pg_temp.player(2), 200)
ON CONFLICT (user_id) DO UPDATE SET balance = EXCLUDED.balance;
UPDATE battle_v3.player_ratings SET rating = 1150, highest_rating = 1150 WHERE user_id = pg_temp.player(2);

DO $$
DECLARE
  first_search uuid;
  second_search uuid;
  original_queue_time timestamptz;
  response jsonb;
  offer_id uuid;
  cancelled_offer_id uuid;
BEGIN
  PERFORM pg_temp.sign_in(1);
  response := public.find_ranked_match();
  first_search := (response->>'search_id')::uuid;
  PERFORM pg_temp.assert_true(response->>'status' = 'searching' AND response->>'rating_range' = '100'
    AND response->>'heartbeat_seconds' = '5' AND response->>'rating' = '1000', 'one click inserts one ranked search with the rating snapshot');
  UPDATE public.battle_matchmaking_queue SET created_at = clock_timestamp() - interval '12 seconds' WHERE user_id = pg_temp.player(1)
    RETURNING created_at INTO original_queue_time;
  PERFORM public.cancel_battle_matchmaking();
  PERFORM pg_temp.assert_true(public.get_ranked_matchmaking()->>'search_id' = first_search::text, 'legacy cancellation cannot remove a ranked search');
  PERFORM pg_temp.expect_error('SELECT public.find_battle_match(0,5,30)', '55000');
  PERFORM pg_temp.expect_error('SELECT public.create_battle_room(0,5,30)', '55000');

  PERFORM pg_temp.sign_in(2);
  response := public.find_ranked_match();
  second_search := (response->>'search_id')::uuid;
  PERFORM pg_temp.assert_true(response->>'status' = 'searching', 'a fresh player cannot borrow an older search range');
  UPDATE public.battle_matchmaking_queue SET created_at = clock_timestamp() - interval '11 seconds' WHERE user_id = pg_temp.player(2);
  response := public.find_ranked_match(second_search);
  offer_id := (response->'offer'->>'match_id')::uuid;
  PERFORM pg_temp.assert_true(response->>'status' = 'offer' AND response->>'search_id' = second_search::text,
    'an offer reserves both searches after both players reach a suitable range');
  PERFORM pg_temp.assert_true((SELECT count(*) = 2 FROM public.battle_matchmaking_queue WHERE ranked_offer_id = offer_id)
    AND (SELECT count(*) = 2 FROM battle_v3.ranked_match_slots WHERE match_id = offer_id)
    AND NOT EXISTS (SELECT 1 FROM battle_v3.battle_escrow WHERE match_id = offer_id), 'pending offers hold both slots and zero coins');

  PERFORM pg_temp.sign_in(3);
  PERFORM pg_temp.assert_true(public.get_ranked_match_offer(offer_id) IS NULL, 'other players cannot inspect the offer');
  PERFORM pg_temp.expect_error(format('SELECT public.respond_to_ranked_offer(%L,true)', offer_id), '42501');

  PERFORM pg_temp.sign_in(1);
  PERFORM pg_temp.assert_true(public.get_ranked_matchmaking()->'offer'->>'match_id' = offer_id::text, 'both clients receive the same offer');
  PERFORM pg_temp.assert_true(public.respond_to_ranked_offer(offer_id, true)->>'state' = 'awaiting_acceptance'
    AND NOT EXISTS (SELECT 1 FROM battle_v3.battle_escrow WHERE match_id = offer_id), 'one acceptance leaves escrow untouched');
  PERFORM pg_temp.sign_in(2);
  response := public.cancel_ranked_matchmaking(second_search);
  PERFORM pg_temp.assert_true(response->>'status' = 'idle' AND public.find_ranked_match(second_search)->>'status' = 'idle',
    'cancel racing a pending offer releases the caller and a stale heartbeat cannot rejoin');
  PERFORM pg_temp.sign_in(1);
  PERFORM pg_temp.assert_true(public.get_ranked_matchmaking()->>'search_id' = first_search::text
    AND (SELECT ranked_status = 'searching' AND created_at = original_queue_time FROM public.battle_matchmaking_queue WHERE user_id = pg_temp.player(1)),
    'the accepting player returns to the queue at the original priority');
  PERFORM pg_temp.assert_true((SELECT v3_state = 'cancelled' FROM public.battle_rooms WHERE id = offer_id)
    AND NOT EXISTS (SELECT 1 FROM public.point_ledger WHERE user_id IN (pg_temp.player(1), pg_temp.player(2))),
    'cancelling a pending offer deducts no coins');

  UPDATE battle_v3.player_ratings SET rating = 1000 WHERE user_id = pg_temp.player(2);
  PERFORM pg_temp.sign_in(2);
  response := public.find_ranked_match();
  second_search := (response->>'search_id')::uuid;
  offer_id := (response->'offer'->>'match_id')::uuid;
  PERFORM pg_temp.assert_true((SELECT count(DISTINCT subject_id) = 3 AND count(DISTINCT difficulty) = 5 AND count(DISTINCT question.id) = 5
    FROM battle_v3.ranked_match_rules AS rules JOIN public.questions AS question ON question.id = ANY(rules.question_ids)
    WHERE rules.match_id = offer_id), 'the five canonical questions span available subjects and difficulty levels');
  PERFORM pg_temp.assert_true((SELECT seconds_per_question = 30 AND points_per_correct = 1 AND points_per_incorrect = 0 AND draws_allowed
    FROM battle_v3.ranked_match_rules WHERE match_id = offer_id), 'fixed ranked rules are snapshotted');
  PERFORM pg_temp.assert_true((SELECT expires_at BETWEEN clock_timestamp() + interval '8 seconds' AND clock_timestamp() + interval '10 seconds'
    FROM battle_v3.ranked_wager_offers WHERE match_id = offer_id), 'the default deadline is ten seconds');

  PERFORM public.respond_to_ranked_offer(offer_id, true);
  PERFORM pg_temp.sign_in(1);
  PERFORM pg_temp.assert_true(public.respond_to_ranked_offer(offer_id, true)->>'state' = 'countdown', 'second acceptance starts the synchronized countdown');
  PERFORM pg_temp.assert_true(public.cancel_ranked_matchmaking(first_search)->>'status' = 'active', 'cancellation after activation returns the committed match');
  PERFORM pg_temp.assert_true((SELECT count(*) = 2 AND sum(amount) = 100 FROM battle_v3.battle_escrow WHERE match_id = offer_id)
    AND NOT EXISTS (SELECT 1 FROM public.battle_matchmaking_queue WHERE ranked_offer_id = offer_id), 'escrow is reserved once and both queue rows are removed');
  PERFORM pg_temp.assert_true(public.find_ranked_match()->'offer'->>'match_id' = offer_id::text, 'an active player cannot receive another offer');
  UPDATE public.battle_rooms SET v3_state = 'cancelled' WHERE id = offer_id;
  cancelled_offer_id := offer_id;

  UPDATE battle_v3.settings SET repeat_pair_limit = 1;
  first_search := (public.find_ranked_match()->>'search_id')::uuid;
  PERFORM pg_temp.sign_in(2);
  response := public.find_ranked_match();
  PERFORM pg_temp.assert_true(response->>'status' = 'searching', 'recent started pairs are capped even after an early cancellation');
  second_search := (response->>'search_id')::uuid;
  UPDATE public.battle_rooms SET started_at = clock_timestamp() - interval '31 minutes' WHERE id = cancelled_offer_id;
  response := public.find_ranked_match(second_search);
  offer_id := (response->'offer'->>'match_id')::uuid;
  PERFORM pg_temp.assert_true(response->>'status' = 'offer', 'pair eligibility returns after the configured window');
  PERFORM public.respond_to_ranked_offer(offer_id, true);
  UPDATE battle_v3.ranked_wager_offers SET creator_accepted_at = NULL,
    opponent_accepted_at = clock_timestamp() - interval '3 seconds',
    expires_at = clock_timestamp() - interval '2 seconds' WHERE match_id = offer_id;
  PERFORM pg_temp.sign_in(1);
  PERFORM pg_temp.assert_true(public.get_ranked_matchmaking()->>'status' = 'idle', 'an unaccepted expired offer stops the search');
  PERFORM pg_temp.sign_in(2);
  PERFORM pg_temp.assert_true(public.get_ranked_matchmaking()->>'search_id' = second_search::text, 'timeout preserves the accepting player’s search');
  PERFORM pg_temp.assert_true((SELECT declined_at IS NULL FROM battle_v3.ranked_wager_offers WHERE match_id = offer_id),
    'timeout never counts as an intentional decline');
  UPDATE public.battle_matchmaking_queue SET heartbeat_at = clock_timestamp() - interval '21 seconds' WHERE user_id = pg_temp.player(2);
  PERFORM pg_temp.assert_true(public.find_ranked_match(second_search)->>'status' = 'idle', 'expired heartbeats cannot revive a disconnected player');
END;
$$;

DO $$
DECLARE
  kept_search_id uuid;
  offer_id uuid;
  attempt integer;
BEGIN
  FOR attempt IN 1..3 LOOP
    PERFORM pg_temp.sign_in(3);
    kept_search_id := (public.find_ranked_match()->>'search_id')::uuid;
    PERFORM pg_temp.sign_in(4);
    offer_id := (public.find_ranked_match()->'offer'->>'match_id')::uuid;
    PERFORM pg_temp.sign_in(3);
    PERFORM public.respond_to_ranked_offer(offer_id, true);
    PERFORM pg_temp.sign_in(4);
    PERFORM pg_temp.assert_true(public.respond_to_ranked_offer(offer_id, false)->>'state' = 'cancelled', 'decline cancels the offer');
    PERFORM public.respond_to_ranked_offer(offer_id, false);
    PERFORM pg_temp.assert_true((SELECT count(*) = attempt FROM battle_v3.ranked_wager_offers WHERE declined_by = pg_temp.player(4)),
      'each offer counts as at most one intentional decline');
    PERFORM pg_temp.sign_in(3);
    PERFORM pg_temp.assert_true(public.get_ranked_matchmaking()->>'search_id' = kept_search_id::text, 'each decline preserves the accepting player’s priority');
  END LOOP;
  PERFORM pg_temp.sign_in(4);
  PERFORM pg_temp.assert_true(public.find_ranked_match()->>'status' = 'cooldown', 'repeated intentional declines incur a cooldown');
  UPDATE battle_v3.ranked_wager_offers SET declined_at = declined_at - interval '31 seconds' WHERE declined_by = pg_temp.player(4);
  PERFORM pg_temp.assert_true(public.find_ranked_match()->>'status' = 'offer', 'search is allowed after cooldown');
END;
$$;

SET LOCAL ROLE authenticated;
SELECT pg_temp.sign_in(5);
SELECT pg_temp.expect_error('SELECT * FROM public.battle_matchmaking_queue', '42501');
SELECT pg_temp.expect_error('SELECT * FROM battle_v3.ranked_match_rules', '42501');
SELECT pg_temp.assert_true(public.get_ranked_matchmaking()->>'status' = 'idle', 'ranked queue status is caller-scoped');
DO $$
DECLARE
  legacy_room public.battle_rooms;
BEGIN
  SELECT * INTO legacy_room FROM public.create_battle_room(0, 5, 30);
  PERFORM pg_temp.assert_true(legacy_room.status = 'waiting', 'an idle player can still create a legacy room');
  PERFORM pg_temp.sign_in(1);
  SELECT * INTO legacy_room FROM public.join_battle_room(legacy_room.id);
  PERFORM pg_temp.assert_true(legacy_room.status = 'active' AND public.find_ranked_match()->>'status' = 'busy',
    'an active legacy battle blocks ranked admission');
END;
$$;
RESET ROLE;
SET LOCAL ROLE anon;
SELECT pg_temp.expect_error('SELECT public.find_ranked_match()', '42501');
RESET ROLE;

ROLLBACK;
