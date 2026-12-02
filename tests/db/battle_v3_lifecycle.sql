-- Run against an isolated database with the repository migrations applied.
BEGIN;

CREATE FUNCTION pg_temp.assert_true(condition boolean, description text)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF condition IS NOT TRUE THEN
    RAISE EXCEPTION 'Assertion failed: %', description;
  END IF;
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

INSERT INTO auth.users (id, email) VALUES
  ('11111111-0000-4000-8000-000000000001', 'battle-host@example.test'),
  ('11111111-0000-4000-8000-000000000002', 'battle-guest@example.test'),
  ('11111111-0000-4000-8000-000000000003', 'battle-observer@example.test');

SELECT pg_temp.expect_error($query$
  INSERT INTO public.battle_rooms (creator_id, status, v3_mode, v3_state)
  VALUES ('11111111-0000-4000-8000-000000000001', 'v3', 'private', 'private_room_waiting')
$query$, '55000');

UPDATE battle_v3.settings SET enabled = true;

INSERT INTO public.battle_rooms (id, creator_id, opponent_id, status, v3_mode, v3_state)
VALUES (
  '22222222-0000-4000-8000-000000000001',
  '11111111-0000-4000-8000-000000000001',
  '11111111-0000-4000-8000-000000000002', 'v3', 'ranked', 'awaiting_acceptance'
);

INSERT INTO public.battle_rooms (id, creator_id, status, v3_mode, v3_state)
VALUES ('22222222-0000-4000-8000-000000000002',
        '11111111-0000-4000-8000-000000000001', 'v3', 'private', 'private_room_waiting');

INSERT INTO public.battle_rooms (id, creator_id)
VALUES ('22222222-0000-4000-8000-000000000003', '11111111-0000-4000-8000-000000000001');

SELECT pg_temp.expect_error($query$
  INSERT INTO public.battle_rooms (creator_id, status, v3_mode, v3_state)
  VALUES ('11111111-0000-4000-8000-000000000001', 'v3', 'ranked', 'awaiting_acceptance')
$query$, '55000');
SELECT pg_temp.expect_error($query$
  INSERT INTO public.battle_rooms (creator_id, opponent_id, status, v3_mode, v3_state)
  VALUES ('11111111-0000-4000-8000-000000000001', '11111111-0000-4000-8000-000000000001',
          'v3', 'ranked', 'awaiting_acceptance')
$query$, '23514');
SELECT pg_temp.expect_error($query$
  INSERT INTO public.battle_rooms (creator_id, status, v3_mode, v3_state, wager_points)
  VALUES ('11111111-0000-4000-8000-000000000001', 'v3', 'private', 'private_room_waiting', 50)
$query$, '23514');
SELECT pg_temp.expect_error($query$
  INSERT INTO public.battle_rooms (creator_id, status, v3_mode, v3_state)
  VALUES ('11111111-0000-4000-8000-000000000001', 'v3', 'training', 'active')
$query$, '22P02');

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '11111111-0000-4000-8000-000000000001', true);

SELECT pg_temp.assert_true(
  (SELECT mode = 'ranked' AND state = 'awaiting_acceptance' AND completed_at IS NULL
   FROM public.get_battle_v3_state('22222222-0000-4000-8000-000000000001')),
  'the ranked participant reads the pending state via the RPC'
);
SELECT pg_temp.assert_true(NOT EXISTS (
  SELECT 1 FROM public.battle_rooms WHERE id IN ('22222222-0000-4000-8000-000000000001',
                                                  '22222222-0000-4000-8000-000000000002')
), 'participants use the state RPC instead of raw V3 rows');
SELECT pg_temp.assert_true(EXISTS (
  SELECT 1 FROM public.battle_rooms WHERE id = '22222222-0000-4000-8000-000000000003'
), 'legacy room reads are preserved');
SELECT pg_temp.expect_error($query$
  INSERT INTO public.battle_rooms (creator_id, status, v3_mode, v3_state)
  VALUES ('11111111-0000-4000-8000-000000000001', 'v3', 'private', 'private_room_waiting')
$query$, '42501');
WITH attempted_update AS (
  UPDATE public.battle_rooms SET v3_state = 'completed'
  WHERE id = '22222222-0000-4000-8000-000000000001' RETURNING id
)
SELECT pg_temp.assert_true(NOT EXISTS (SELECT 1 FROM attempted_update), 'participants cannot set authoritative state');
SELECT pg_temp.expect_error($query$
  SELECT public.complete_battle_room('22222222-0000-4000-8000-000000000001')
$query$, 'P0001');
SELECT pg_temp.expect_error($query$
  SELECT public.cancel_battle_room('22222222-0000-4000-8000-000000000002')
$query$, 'P0001');
SELECT pg_temp.expect_error($query$
  SELECT public.settle_battle_abandonment('22222222-0000-4000-8000-000000000001', false)
$query$, '42501');

SELECT set_config('request.jwt.claim.sub', '11111111-0000-4000-8000-000000000002', true);
SELECT pg_temp.assert_true(EXISTS (
  SELECT 1 FROM public.get_battle_v3_state('22222222-0000-4000-8000-000000000001')
), 'the second ranked participant can fetch the offer state');
SELECT pg_temp.assert_true(NOT EXISTS (
  SELECT 1 FROM public.get_battle_v3_state('22222222-0000-4000-8000-000000000002')
), 'a guest requires private room membership');
SELECT pg_temp.expect_error($query$
  SELECT public.join_battle_room('22222222-0000-4000-8000-000000000002')
$query$, 'P0001');

SELECT set_config('request.jwt.claim.sub', '11111111-0000-4000-8000-000000000003', true);
SELECT pg_temp.assert_true(NOT EXISTS (
  SELECT 1 FROM public.get_battle_v3_state('22222222-0000-4000-8000-000000000001')
), 'an authenticated observer cannot read ranked state');
RESET ROLE;
SET LOCAL ROLE anon;
SELECT pg_temp.expect_error($query$
  SELECT public.get_battle_v3_state('22222222-0000-4000-8000-000000000001')
$query$, '42501');
RESET ROLE;

DO $$
DECLARE
  ranked_id constant uuid := '22222222-0000-4000-8000-000000000001';
  private_id constant uuid := '22222222-0000-4000-8000-000000000002';
  guest_id constant uuid := '11111111-0000-4000-8000-000000000002';
BEGIN
  PERFORM pg_temp.expect_error(format('UPDATE public.battle_rooms SET v3_state = ''active'' WHERE id = %L', ranked_id), '55000');
  PERFORM pg_temp.expect_error(format('UPDATE public.battle_rooms SET v3_mode = ''private'' WHERE id = %L', ranked_id), '55000');
  PERFORM pg_temp.expect_error(format('UPDATE public.battle_rooms SET v3_state = ''ready'' WHERE id = %L', private_id), '23514');

  PERFORM set_config('request.jwt.claim.sub', '11111111-0000-4000-8000-000000000001', true);
  PERFORM public.respond_to_ranked_offer(ranked_id, true);
  PERFORM set_config('request.jwt.claim.sub', guest_id::text, true);
  PERFORM public.respond_to_ranked_offer(ranked_id, true);
  UPDATE battle_v3.settings SET enabled = false;
  UPDATE public.battle_rooms SET v3_state = 'countdown' WHERE id = ranked_id;
  UPDATE public.battle_rooms SET v3_state = 'active' WHERE id = ranked_id;
  UPDATE public.battle_rooms SET v3_state = 'round_results' WHERE id = ranked_id;
  UPDATE public.battle_rooms SET v3_state = 'active' WHERE id = ranked_id;
  UPDATE public.battle_rooms SET v3_state = 'round_results' WHERE id = ranked_id;
  UPDATE public.battle_rooms SET v3_state = 'completed', winner_id = guest_id, opponent_score = 1 WHERE id = ranked_id;
  PERFORM pg_temp.assert_true((SELECT completed_at IS NOT NULL FROM public.battle_rooms WHERE id = ranked_id),
    'completion stamps the terminal date even after new admissions close');
  PERFORM pg_temp.expect_error(format('UPDATE public.battle_rooms SET v3_state = ''completed'' WHERE id = %L', ranked_id), '55000');
  PERFORM pg_temp.expect_error(format('UPDATE public.battle_rooms SET v3_state = ''cancelled'' WHERE id = %L', ranked_id), '55000');

  UPDATE public.battle_rooms SET v3_state = 'ready', opponent_id = guest_id WHERE id = private_id;
  UPDATE public.battle_rooms SET v3_state = 'private_room_waiting', opponent_id = NULL WHERE id = private_id;
  UPDATE public.battle_rooms SET v3_state = 'expired' WHERE id = private_id;
  PERFORM pg_temp.expect_error(format('UPDATE public.battle_rooms SET v3_state = ''ready'' WHERE id = %L', private_id), '55000');
  PERFORM pg_temp.assert_true(NOT EXISTS (
    SELECT 1 FROM public.point_ledger WHERE user_id IN (
      '11111111-0000-4000-8000-000000000001', '11111111-0000-4000-8000-000000000002'
    )
  ), 'V3 lifecycle changes create no legacy ledger entries');
END;
$$;

ROLLBACK;
