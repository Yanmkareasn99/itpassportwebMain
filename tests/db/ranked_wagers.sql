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

CREATE FUNCTION pg_temp.offer(creator uuid, opponent uuid)
RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO public.battle_rooms (creator_id, opponent_id, status, v3_mode, v3_state)
  VALUES (creator, opponent, 'v3', 'ranked', 'awaiting_acceptance') RETURNING id;
$$;

CREATE FUNCTION pg_temp.respond(player uuid, offer_id uuid, accept boolean)
RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', player::text, true);
  RETURN public.respond_to_ranked_offer(offer_id, accept);
END;
$$;

CREATE FUNCTION pg_temp.round_results(offer_id uuid, score_a integer, score_b integer)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  UPDATE public.battle_rooms SET v3_state = 'countdown' WHERE id = offer_id;
  UPDATE public.battle_rooms SET v3_state = 'active' WHERE id = offer_id;
  UPDATE public.battle_rooms SET v3_state = 'round_results', creator_score = score_a, opponent_score = score_b WHERE id = offer_id;
END;
$$;

WITH examples(gap, stronger, weaker) AS (VALUES (0,50,50), (100,36,64), (200,24,76), (300,15,85), (400,9,91))
SELECT pg_temp.assert_true(bool_and(
  wager.original_creator_win = stronger AND wager.original_opponent_win = weaker
  AND wager.effective_creator_win = stronger AND wager.effective_opponent_win = weaker
  AND reversed_wager.effective_creator_win = weaker AND reversed_wager.effective_opponent_win = stronger
), 'fully affordable wagers follow the reference table in either orientation')
FROM examples
CROSS JOIN LATERAL battle_v3.project_elo(1000 + gap, 1000, 32) AS projection
CROSS JOIN LATERAL battle_v3.project_ranked_wager(projection.expected_a, 50, 2500, 800) AS wager
CROSS JOIN LATERAL battle_v3.project_ranked_wager(projection.expected_b, 50, 2500, 800) AS reversed_wager;

WITH balances(expected_creator, base, balance_a, balance_b, coins_a, coins_b) AS (
  VALUES (0.70, 5, 3, 2, 1, 3), (0.5, 50, 40, 17, 17, 17), (0.75, 50, 0, 100, 0, 0),
    (1.0, 50, 7, 0, 0, 7), (0.5, 0, 0, 0, 0, 0), (0.5, 1, 1, 0, 0, 0),
    (1.0, 1073741823, 2147483647, 0, 0, 2147483646)
)
SELECT pg_temp.assert_true(bool_and(effective_creator_win = coins_a AND effective_opponent_win = coins_b),
  'shared scaling floors exactly and handles zero loss, zero balance and the maximum setting')
FROM balances CROSS JOIN LATERAL battle_v3.project_ranked_wager(expected_creator, base, balance_a, balance_b);

SELECT pg_temp.expect_error('SELECT battle_v3.project_ranked_wager(0.5, -1, 10, 10)', '22023');
SELECT pg_temp.expect_error('SELECT battle_v3.project_ranked_wager(0.5, 1073741824, 10, 10)', '22023');
SELECT pg_temp.expect_error('SELECT battle_v3.project_ranked_wager(0.5, 50, -1, 10)', '22023');

INSERT INTO auth.users (id, email) VALUES
  ('61111111-0000-4000-8000-000000000001', 'wager-host@example.test'),
  ('61111111-0000-4000-8000-000000000002', 'wager-guest@example.test'),
  ('61111111-0000-4000-8000-000000000003', 'wager-outsider@example.test');
UPDATE public.profiles SET name = 'Ranked Guest', avatar_url = 'https://example.test/avatar' WHERE id = '61111111-0000-4000-8000-000000000002';
UPDATE public.profiles SET is_admin = true WHERE id = '61111111-0000-4000-8000-000000000001';
UPDATE battle_v3.player_ratings SET rating = 1400, highest_rating = 1400 WHERE user_id = '61111111-0000-4000-8000-000000000001';
UPDATE battle_v3.player_ratings SET rating = 1200, highest_rating = 1200 WHERE user_id = '61111111-0000-4000-8000-000000000002';
INSERT INTO public.profile_points (user_id, balance) VALUES
  ('61111111-0000-4000-8000-000000000001', 2500), ('61111111-0000-4000-8000-000000000002', 800);
UPDATE battle_v3.settings SET enabled = true, offer_acceptance_seconds = 120;
INSERT INTO public.battle_rooms (id, creator_id, opponent_id, status, v3_mode, v3_state) VALUES (
  '62222222-0000-4000-8000-000000000001', '61111111-0000-4000-8000-000000000001',
  '61111111-0000-4000-8000-000000000002', 'v3', 'ranked', 'awaiting_acceptance'
);

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '61111111-0000-4000-8000-000000000003', true);
SELECT pg_temp.assert_true(public.get_ranked_match_offer('62222222-0000-4000-8000-000000000001') IS NULL, 'the offer is private to its participants');
SELECT pg_temp.expect_error($$SELECT public.respond_to_ranked_offer('62222222-0000-4000-8000-000000000001', true)$$, '42501');
SELECT pg_temp.expect_error($$SELECT public.adjust_user_points(auth.uid(), 500, 'ranked_wager_win')$$, '42501');
WITH updated AS (UPDATE public.point_settings SET value = 999 WHERE key = 'ranked_base_wager' RETURNING key)
SELECT pg_temp.assert_true(NOT EXISTS (SELECT 1 FROM updated), 'players cannot change the base wager');

SELECT set_config('request.jwt.claim.sub', '61111111-0000-4000-8000-000000000001', true);
SELECT pg_temp.assert_true((SELECT offer->'win' = '{"rp":8,"mc":24}'::jsonb AND offer->'loss' = '{"rp":-24,"mc":-76}'::jsonb
  AND offer->'draw' = '{"rp":-8,"mc":0}'::jsonb AND offer->'opponent'->>'name' = 'Ranked Guest'
  AND offer->'opponent'->>'avatar_url' = 'https://example.test/avatar' AND NOT (offer->'opponent' ? 'email')
  AND (offer->>'expires_at')::timestamptz > (offer->>'server_time')::timestamptz
  FROM (SELECT public.get_ranked_match_offer() AS offer) AS data), 'the participant sees the frozen offer, profiles and deadline');
SELECT pg_temp.expect_error($$UPDATE public.point_settings SET value = 1073741824 WHERE key = 'ranked_base_wager'$$, '23514');
UPDATE public.point_settings SET value = 70 WHERE key = 'ranked_base_wager';
SELECT pg_temp.assert_true(public.respond_to_ranked_offer('62222222-0000-4000-8000-000000000001', true)->>'state' = 'awaiting_acceptance',
  'one acceptance leaves the offer pending');
SELECT pg_temp.assert_true((SELECT balance = 2500 FROM public.profile_points WHERE user_id = auth.uid()), 'the first acceptance reserves nothing');
RESET ROLE;

CREATE FUNCTION pg_temp.fail_payout()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.reason = 'ranked_wager_win' AND current_setting('battle_v3_test.fail_payout', true) = 'true' THEN
    RAISE EXCEPTION 'Simulated ledger failure' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER fail_test_payout BEFORE INSERT ON public.point_ledger FOR EACH ROW EXECUTE FUNCTION pg_temp.fail_payout();

DO $$
DECLARE
  creator constant uuid := '61111111-0000-4000-8000-000000000001';
  opponent constant uuid := '61111111-0000-4000-8000-000000000002';
  game constant uuid := '62222222-0000-4000-8000-000000000001';
  offer_id uuid;
  response jsonb;
  creator_start bigint;
  opponent_start bigint;
BEGIN
  PERFORM pg_temp.expect_error(format('UPDATE public.battle_rooms SET v3_state = ''ready'' WHERE id = %L', game), '55000');
  response := pg_temp.respond(opponent, game, true);
  PERFORM pg_temp.assert_true(response->>'state' = 'ready' AND response->'win'->>'mc' = '76', 'the second acceptance activates the exact saved offer');
  PERFORM pg_temp.respond(opponent, game, true);
  PERFORM pg_temp.assert_true((SELECT balance = 2424 FROM public.profile_points WHERE user_id = creator)
    AND (SELECT balance = 776 FROM public.profile_points WHERE user_id = opponent)
    AND (SELECT sum(amount) = 100 AND count(*) = 2 FROM battle_v3.battle_escrow WHERE match_id = game AND released_at IS NULL),
    'both max losses are held exactly once even after a duplicate acceptance');
  PERFORM pg_temp.expect_error(format('DELETE FROM public.battle_rooms WHERE id = %L', game), '55000');

  PERFORM pg_temp.round_results(game, 3, 2);
  PERFORM set_config('battle_v3_test.fail_payout', 'true', true);
  PERFORM pg_temp.expect_error(format('UPDATE public.battle_rooms SET v3_state = ''completed'', winner_id = %L WHERE id = %L', creator, game), 'P0001');
  PERFORM set_config('battle_v3_test.fail_payout', 'false', true);
  PERFORM pg_temp.assert_true((SELECT v3_state = 'round_results' FROM public.battle_rooms WHERE id = game)
    AND (SELECT rating = 1400 FROM battle_v3.player_ratings WHERE user_id = creator)
    AND NOT EXISTS (SELECT 1 FROM battle_v3.rating_history WHERE match_id = game)
    AND (SELECT count(*) = 2 AND sum(delta) = -100 FROM public.point_ledger WHERE metadata->>'match_id' = game::text),
    'a failed coin credit rolls back the result, RP and any earlier credit');
  UPDATE public.battle_rooms SET v3_state = 'completed', winner_id = creator WHERE id = game;
  PERFORM pg_temp.expect_error(format('UPDATE public.battle_rooms SET v3_state = ''completed'' WHERE id = %L', game), '55000');
  PERFORM pg_temp.assert_true((SELECT balance = 2524 FROM public.profile_points WHERE user_id = creator)
    AND (SELECT balance = 776 FROM public.profile_points WHERE user_id = opponent)
    AND (SELECT count(*) = 4 AND sum(delta) = 0 FROM public.point_ledger WHERE metadata->>'match_id' = game::text), 'the winner receives one refund and one transfer, conserving MC');
  response := pg_temp.respond(creator, game, true);
  PERFORM pg_temp.assert_true(response->>'net_mc' = '24' AND response->>'net_rp' = '8' AND response->>'outcome' = 'win',
    'the result exposes net winnings separately from escrow return');

  UPDATE public.point_settings SET value = 50 WHERE key = 'ranked_base_wager';
  offer_id := pg_temp.offer(creator, opponent);
  PERFORM pg_temp.respond(opponent, offer_id, true);
  UPDATE public.profile_points SET balance = 0 WHERE user_id = creator;
  response := pg_temp.respond(creator, offer_id, true);
  PERFORM pg_temp.assert_true(response->>'state' = 'cancelled' AND response->>'cancellation_reason' = 'offer_changed'
    AND (SELECT count(*) = 2 FROM battle_v3.ranked_requeue_requests WHERE match_id = offer_id)
    AND NOT EXISTS (SELECT 1 FROM battle_v3.ranked_match_slots WHERE match_id = offer_id)
    AND NOT EXISTS (SELECT 1 FROM battle_v3.battle_escrow WHERE match_id = offer_id), 'a now-unaffordable offer cancels and queues both players without taking coins');

  offer_id := pg_temp.offer(creator, opponent);
  response := pg_temp.respond(creator, offer_id, true);
  PERFORM pg_temp.assert_true(response->>'reduced' = 'true' AND response->'win'->>'mc' = '0' AND response->'loss'->>'mc' = '0',
    'the zero-balance offer has no coin risk');
  PERFORM public.adjust_user_points(creator, 100, 'fixture_earned_after_preview');
  PERFORM pg_temp.respond(opponent, offer_id, true);
  PERFORM pg_temp.round_results(offer_id, 1, 1);
  UPDATE public.battle_rooms SET v3_state = 'completed' WHERE id = offer_id;
  PERFORM pg_temp.assert_true((SELECT count(*) = 2 AND sum(rating_delta) = 0 FROM battle_v3.rating_history WHERE match_id = offer_id)
    AND (SELECT count(*) = 2 AND sum(net_change) = 0 FROM battle_v3.battle_escrow WHERE match_id = offer_id AND released_at IS NOT NULL)
    AND (SELECT balance_before = 100 AND balance_after = 100 FROM battle_v3.battle_escrow WHERE match_id = offer_id AND user_id = creator)
    AND NOT EXISTS (SELECT 1 FROM public.point_ledger WHERE metadata->>'match_id' = offer_id::text), 'a higher balance does not increase the agreed zero-coin offer');

  UPDATE public.profile_points SET balance = 2147483647 WHERE user_id IN (creator, opponent);
  offer_id := pg_temp.offer(creator, opponent);
  PERFORM pg_temp.respond(creator, offer_id, true);
  PERFORM pg_temp.respond(opponent, offer_id, true);
  PERFORM pg_temp.round_results(offer_id, 0, 0);
  UPDATE public.battle_rooms SET v3_state = 'completed' WHERE id = offer_id;
  PERFORM pg_temp.assert_true((SELECT count(*) = 2 AND sum(balance) = 4294967294 FROM public.profile_points WHERE user_id IN (creator, opponent))
    AND NOT EXISTS (SELECT 1 FROM public.point_ledger WHERE metadata->>'match_id' = offer_id::text AND reason = 'ranked_wager_win'), 'a funded draw returns both original reservations');

  offer_id := pg_temp.offer(creator, opponent);
  PERFORM pg_temp.respond(creator, offer_id, true);
  PERFORM pg_temp.respond(opponent, offer_id, true);
  UPDATE public.battle_rooms SET v3_state = 'countdown' WHERE id = offer_id;
  UPDATE public.battle_rooms SET v3_state = 'forfeited', winner_id = opponent WHERE id = offer_id;
  PERFORM pg_temp.assert_true((SELECT balance > 2147483647 FROM public.profile_points WHERE user_id = opponent)
    AND (SELECT sum(balance) = 4294967294 FROM public.profile_points WHERE user_id IN (creator, opponent)), 'a forfeit transfers coins even when the winner exceeds the original balance limit');

  SELECT balance INTO creator_start FROM public.profile_points WHERE user_id = creator;
  SELECT balance INTO opponent_start FROM public.profile_points WHERE user_id = opponent;
  offer_id := pg_temp.offer(creator, opponent);
  PERFORM pg_temp.respond(creator, offer_id, true);
  PERFORM pg_temp.respond(opponent, offer_id, true);
  UPDATE public.battle_rooms SET v3_state = 'cancelled' WHERE id = offer_id;
  PERFORM pg_temp.respond(creator, offer_id, false);
  PERFORM pg_temp.assert_true((SELECT balance = creator_start FROM public.profile_points WHERE user_id = creator)
    AND (SELECT balance = opponent_start FROM public.profile_points WHERE user_id = opponent)
    AND (SELECT count(*) = 4 AND sum(delta) = 0 FROM public.point_ledger WHERE metadata->>'match_id' = offer_id::text)
    AND NOT EXISTS (SELECT 1 FROM battle_v3.rating_history WHERE match_id = offer_id), 'cancellation returns both reserves once and creates no rating history');

  offer_id := pg_temp.offer(creator, opponent);
  PERFORM pg_temp.respond(creator, offer_id, true);
  UPDATE battle_v3.player_ratings SET rating = rating - 1 WHERE user_id = opponent;
  response := pg_temp.respond(opponent, offer_id, true);
  PERFORM pg_temp.assert_true(response->>'state' = 'cancelled' AND response->>'cancellation_reason' = 'offer_changed'
    AND (SELECT count(*) = 2 FROM battle_v3.ranked_requeue_requests WHERE match_id = offer_id)
    AND NOT EXISTS (SELECT 1 FROM battle_v3.battle_escrow WHERE match_id = offer_id), 'a changed rating invalidates the offer before any debit');

  offer_id := pg_temp.offer(creator, opponent);
  UPDATE battle_v3.ranked_wager_offers SET expires_at = clock_timestamp() - interval '1 second' WHERE match_id = offer_id;
  PERFORM pg_temp.assert_true(public.get_ranked_match_offer(offer_id)->>'state' = 'expired'
    AND NOT EXISTS (SELECT 1 FROM battle_v3.battle_escrow WHERE match_id = offer_id), 'an expired offer releases slots before any deduction');

  PERFORM pg_temp.assert_true(public.claim_daily_login() > 2147483647, 'daily login supports the widened wallet after a payout');
END;
$$;

ROLLBACK;
