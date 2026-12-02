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

CREATE FUNCTION pg_temp.accept_offer(match_id uuid, creator uuid, opponent uuid)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', creator::text, true);
  PERFORM public.respond_to_ranked_offer(match_id, true);
  PERFORM set_config('request.jwt.claim.sub', opponent::text, true);
  PERFORM public.respond_to_ranked_offer(match_id, true);
END;
$$;

WITH cases (gap, win, draw, loss) AS (
  VALUES (0, 16, 0, -16), (100, 12, -4, -20), (200, 8, -8, -24), (300, 5, -11, -27), (400, 3, -13, -29)
)
SELECT pg_temp.assert_true(bool_and(
  stronger.delta_a_if_win = win AND stronger.delta_a_if_draw = draw AND stronger.delta_a_if_loss = loss
  AND weaker.delta_a_if_win = -loss AND weaker.delta_a_if_draw = -draw AND weaker.delta_a_if_loss = -win
  AND stronger.expected_a + stronger.expected_b = 1
), 'both sides match the specified 32-K Elo outcomes')
FROM cases
CROSS JOIN LATERAL battle_v3.project_elo(1000 + gap, 1000, 32) AS stronger
CROSS JOIN LATERAL battle_v3.project_elo(1000, 1000 + gap, 32) AS weaker;

SELECT pg_temp.assert_true((SELECT delta_a_if_draw = -5 FROM battle_v3.project_elo(1400, 1000, 11)),
  'the exact -4.5 draw rounds away from zero');
SELECT pg_temp.assert_true((SELECT delta_a_if_draw = 5 FROM battle_v3.project_elo(1000, 1400, 11)),
  'the exact +4.5 draw rounds away from zero');
SELECT pg_temp.assert_true((SELECT delta_a_if_loss = -16 FROM battle_v3.project_elo(1000, 1000, 31)),
  'an equal-rating -15.5 loss rounds away from zero');
SELECT pg_temp.assert_true((SELECT delta_a_if_win = 0 AND delta_a_if_draw = -15 AND delta_a_if_loss = -31
  FROM battle_v3.project_elo(2147483647, '-2147483648'::integer, 31)), 'the integer rating extremes retain the proper odd-K rounding');
SELECT pg_temp.expect_error('SELECT battle_v3.project_elo(1000, 1000, 0)', '22023');

CREATE FUNCTION pg_temp.reject_rating_history()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('battle_v3_test.fail_history', true) = 'true' THEN
    RAISE EXCEPTION 'Simulated failure writing rating history' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER reject_test_rating_history
BEFORE INSERT ON battle_v3.rating_history
FOR EACH ROW EXECUTE FUNCTION pg_temp.reject_rating_history();

INSERT INTO auth.users (id, email) VALUES
  ('51111111-0000-4000-8000-000000000001', 'elo-creator@example.test'),
  ('51111111-0000-4000-8000-000000000002', 'elo-opponent@example.test'),
  ('51111111-0000-4000-8000-000000000003', 'elo-observer@example.test');

DO $$
DECLARE
  creator constant uuid := '51111111-0000-4000-8000-000000000001';
  opponent constant uuid := '51111111-0000-4000-8000-000000000002';
  observer constant uuid := '51111111-0000-4000-8000-000000000003';
  game uuid;
  next_game uuid;
BEGIN
  UPDATE battle_v3.settings SET enabled = true;
  UPDATE battle_v3.player_ratings SET rating = 1400, highest_rating = 1400, wins = 3, losses = 1,
    matches_played = 4, placement_matches_completed = 4, current_win_streak = 1,
    longest_win_streak = 2, last_ranked_match_at = now() WHERE user_id = creator;
  UPDATE battle_v3.player_ratings SET rating = 1200, highest_rating = 1200 WHERE user_id = opponent;

  INSERT INTO public.battle_rooms (creator_id, opponent_id, status, v3_mode, v3_state)
  VALUES (creator, opponent, 'v3', 'ranked', 'awaiting_acceptance') RETURNING id INTO game;

  PERFORM pg_temp.assert_true((SELECT creator_rating = 1400 AND opponent_rating = 1200 AND k_factor = 32
    AND algorithm_version = 1 AND creator_delta_if_win = 8 AND creator_delta_if_draw = -8 AND creator_delta_if_loss = -24
    AND abs(creator_expected - 0.7597469266479578) < 0.000000000000001
    FROM battle_v3.ranked_rating_snapshots WHERE match_id = game), 'offer snapshots the rankings, expected values and all deltas');

  PERFORM pg_temp.expect_error(format($query$
    INSERT INTO public.battle_rooms (creator_id, opponent_id, status, v3_mode, v3_state)
    VALUES (%L, %L, 'v3', 'ranked', 'awaiting_acceptance')
  $query$, observer, creator), '23505');
  PERFORM pg_temp.assert_true(NOT EXISTS (
    SELECT 1 FROM battle_v3.ranked_match_slots WHERE user_id = observer
  ), 'a conflicting reservation leaves the other user free');
  PERFORM pg_temp.expect_error(format('UPDATE public.battle_rooms SET opponent_id = %L WHERE id = %L', observer, game), '55000');

  UPDATE battle_v3.settings SET elo_k_factor = 64;
  UPDATE public.profiles SET name = 'Renamed player' WHERE id = creator;
  PERFORM pg_temp.accept_offer(game, creator, opponent);
  UPDATE public.battle_rooms SET v3_state = 'countdown' WHERE id = game;
  UPDATE public.battle_rooms SET v3_state = 'active' WHERE id = game;
  UPDATE public.battle_rooms SET v3_state = 'round_results', creator_score = 2, opponent_score = 3 WHERE id = game;

  PERFORM pg_temp.expect_error(format('UPDATE public.battle_rooms SET v3_state = ''completed'', winner_id = %L WHERE id = %L', creator, game), '23514');
  PERFORM set_config('battle_v3_test.fail_history', 'true', true);
  PERFORM pg_temp.expect_error(format('UPDATE public.battle_rooms SET v3_state = ''completed'', winner_id = %L WHERE id = %L', opponent, game), 'P0001');
  PERFORM set_config('battle_v3_test.fail_history', 'false', true);

  PERFORM pg_temp.assert_true(
    (SELECT v3_state = 'round_results' AND completed_at IS NULL FROM public.battle_rooms WHERE id = game)
    AND (SELECT rating = 1400 FROM battle_v3.player_ratings WHERE user_id = creator)
    AND (SELECT rating = 1200 FROM battle_v3.player_ratings WHERE user_id = opponent)
    AND (SELECT count(*) = 2 FROM battle_v3.ranked_match_slots WHERE match_id = game)
    AND NOT EXISTS (SELECT 1 FROM battle_v3.rating_history WHERE match_id = game),
    'a failed history insert rolls back ratings, result and reservations');

  UPDATE public.battle_rooms SET v3_state = 'completed', winner_id = opponent WHERE id = game;
  PERFORM pg_temp.expect_error(format('UPDATE public.battle_rooms SET v3_state = ''completed'' WHERE id = %L', game), '55000');

  PERFORM pg_temp.assert_true((SELECT count(*) = 2 AND sum(rating_delta) = 0
    FROM battle_v3.rating_history WHERE match_id = game), 'each participant receives one equal-and-opposite history entry');
  PERFORM pg_temp.assert_true((SELECT rating_before = 1400 AND rating_after = 1376 AND rating_delta = -24
    AND outcome = 'loss' AND opponent_id = opponent AND algorithm_version = 1 AND created_at IS NOT NULL
    FROM battle_v3.rating_history WHERE match_id = game AND user_id = creator), 'history records the frozen loss despite a settings change');
  PERFORM pg_temp.assert_true((SELECT rating = 1376 AND highest_rating = 1400 AND losses = 2
    AND matches_played = 5 AND placement_matches_completed = 5 AND current_win_streak = 0 AND longest_win_streak = 2
    AND last_ranked_match_at = updated_at FROM battle_v3.player_ratings WHERE user_id = creator), 'loss updates statistics and completes placement');
  PERFORM pg_temp.assert_true((SELECT rating = 1224 AND highest_rating = 1224 AND wins = 1
    AND placement_matches_completed = 1 AND current_win_streak = 1 AND longest_win_streak = 1
    FROM battle_v3.player_ratings WHERE user_id = opponent), 'win updates the opponent’s rating and streak');

  INSERT INTO public.battle_rooms (creator_id, opponent_id, status, v3_mode, v3_state)
  VALUES (creator, opponent, 'v3', 'ranked', 'awaiting_acceptance') RETURNING id INTO next_game;
  PERFORM pg_temp.assert_true((SELECT k_factor = 64 AND creator_rating = 1376 AND opponent_rating = 1224
    FROM battle_v3.ranked_rating_snapshots WHERE match_id = next_game), 'the next offer uses the new K and post-match ratings');
  PERFORM pg_temp.accept_offer(next_game, creator, opponent);
  UPDATE public.battle_rooms SET v3_state = 'countdown' WHERE id = next_game;
  UPDATE public.battle_rooms SET v3_state = 'forfeited', winner_id = opponent WHERE id = next_game;
  PERFORM pg_temp.assert_true((SELECT array_agg(outcome::text ORDER BY outcome::text) = ARRAY['forfeit_loss', 'forfeit_win']
    FROM battle_v3.rating_history WHERE match_id = next_game), 'forfeit outcomes have auditable history');
  PERFORM pg_temp.assert_true((SELECT wins = 2 AND current_win_streak = 2 AND longest_win_streak = 2
    AND matches_played = 2 AND placement_matches_completed = 1 FROM battle_v3.player_ratings WHERE user_id = opponent),
    'forfeits count toward outcomes and streaks without crediting placements');

  INSERT INTO public.battle_rooms (creator_id, opponent_id, status, v3_mode, v3_state)
  VALUES (creator, observer, 'v3', 'ranked', 'awaiting_acceptance') RETURNING id INTO next_game;
  PERFORM pg_temp.accept_offer(next_game, creator, observer);
  UPDATE public.battle_rooms SET v3_state = 'countdown' WHERE id = next_game;
  UPDATE public.battle_rooms SET v3_state = 'active' WHERE id = next_game;
  UPDATE public.battle_rooms SET v3_state = 'round_results' WHERE id = next_game;
  UPDATE public.battle_rooms SET v3_state = 'completed' WHERE id = next_game;
  PERFORM pg_temp.assert_true((SELECT count(*) = 2 AND sum(rating_delta) = 0 AND bool_and(outcome = 'draw')
    FROM battle_v3.rating_history WHERE match_id = next_game), 'a draw conserves RP and records one draw for each player');
  PERFORM pg_temp.assert_true((SELECT draws = 1 AND placement_matches_completed = 1 AND rating > 1000
    FROM battle_v3.player_ratings WHERE user_id = observer), 'the lower-rated player gains RP and placement credit from the draw');
  PERFORM pg_temp.assert_true((SELECT draws = 1 AND placement_matches_completed = 5
    FROM battle_v3.player_ratings WHERE user_id = creator), 'placement credit remains capped after five matches');

  INSERT INTO public.battle_rooms (creator_id, opponent_id, status, v3_mode, v3_state)
  VALUES (creator, observer, 'v3', 'ranked', 'awaiting_acceptance') RETURNING id INTO next_game;
  UPDATE public.battle_rooms SET v3_state = 'expired' WHERE id = next_game;
  PERFORM pg_temp.assert_true(NOT EXISTS (SELECT 1 FROM battle_v3.rating_history WHERE match_id = next_game)
    AND NOT EXISTS (SELECT 1 FROM battle_v3.ranked_match_slots WHERE match_id = next_game), 'expired offers release slots without rating changes');

  INSERT INTO public.battle_rooms (creator_id, status, v3_mode, v3_state)
  VALUES (creator, 'v3', 'private', 'private_room_waiting') RETURNING id INTO next_game;
  UPDATE public.battle_rooms SET v3_state = 'ready', opponent_id = observer WHERE id = next_game;
  UPDATE public.battle_rooms SET v3_state = 'countdown' WHERE id = next_game;
  UPDATE public.battle_rooms SET v3_state = 'active' WHERE id = next_game;
  UPDATE public.battle_rooms SET v3_state = 'round_results' WHERE id = next_game;
  UPDATE public.battle_rooms SET v3_state = 'completed' WHERE id = next_game;
  PERFORM pg_temp.assert_true(NOT EXISTS (SELECT 1 FROM battle_v3.rating_history WHERE match_id = next_game)
    AND NOT EXISTS (SELECT 1 FROM battle_v3.ranked_rating_snapshots WHERE match_id = next_game), 'private play does not create rating records');

  INSERT INTO public.battle_rooms (creator_id, opponent_id, status, v3_mode, v3_state)
  VALUES (creator, opponent, 'v3', 'ranked', 'awaiting_acceptance') RETURNING id INTO next_game;
  PERFORM pg_temp.accept_offer(next_game, creator, opponent);
  PERFORM set_config('request.jwt.claim.sub', opponent::text, true);
  PERFORM public.delete_own_account();
  PERFORM pg_temp.assert_true((SELECT v3_state = 'cancelled' FROM public.battle_rooms WHERE id = next_game)
    AND NOT EXISTS (SELECT 1 FROM battle_v3.ranked_match_slots WHERE match_id = next_game), 'account deletion cancels a ready room and frees both slots');
  PERFORM pg_temp.assert_true((SELECT count(*) = 3 AND count(*) FILTER (WHERE opponent_id IS NULL) = 2
    FROM battle_v3.rating_history WHERE user_id = creator), 'the remaining player retains their history without the deleted opponent identifier');
  PERFORM pg_temp.assert_true(NOT EXISTS (SELECT 1 FROM public.point_ledger WHERE user_id IN (creator, opponent, observer)),
    'rating settlement does not touch the coin ledger');
END;
$$;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '51111111-0000-4000-8000-000000000001', true);
SELECT pg_temp.expect_error('SELECT * FROM battle_v3.ranked_rating_snapshots', '42501');
SELECT pg_temp.expect_error('DELETE FROM battle_v3.rating_history', '42501');
RESET ROLE;

ROLLBACK;
