-- Run against an isolated database with the repository migrations applied.
BEGIN;

CREATE FUNCTION pg_temp.check_result(condition boolean, description text)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF condition IS NOT TRUE THEN RAISE EXCEPTION 'Assertion failed: %', description; END IF;
END;
$$;

CREATE FUNCTION pg_temp.player(n integer)
RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('12130000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid;
$$;

INSERT INTO auth.users (id, email)
SELECT pg_temp.player(n), 'records-' || n || '@example.test' FROM generate_series(1,16) AS n;
INSERT INTO public.profile_points (user_id, balance)
SELECT pg_temp.player(n), 200 FROM generate_series(1,16) AS n
ON CONFLICT (user_id) DO UPDATE SET balance = EXCLUDED.balance;
UPDATE battle_v3.settings SET enabled = true;

UPDATE battle_v3.player_ratings
SET rating = 1430, highest_rating = 1430, placement_matches_completed = 5, wins = 2, losses = 1, draws = 2,
  matches_played = 5, last_ranked_match_at = now()
WHERE user_id BETWEEN pg_temp.player(2) AND pg_temp.player(13);
UPDATE battle_v3.player_ratings SET rating = 1900, highest_rating = 1900 WHERE user_id = pg_temp.player(15);
UPDATE battle_v3.player_ratings
SET rating = 1155, highest_rating = 1450, placement_matches_completed = 5, wins = 2, losses = 4, draws = 1,
  matches_played = 7, current_win_streak = 1, longest_win_streak = 1, last_ranked_match_at = now()
WHERE user_id = pg_temp.player(1);

-- These saved results survive a former host's deleted rooms. The placement
-- peak was 1450 RP. The caller first earned a badge at 1300 RP.
INSERT INTO battle_v3.rating_history (match_id, user_id, opponent_id, rating_before, rating_after,
  rating_delta, outcome, algorithm_version, created_at)
SELECT pg_temp.player(100 + n), pg_temp.player(1), pg_temp.player(2), before_rp, after_rp,
  after_rp - before_rp, outcome::battle_v3.rating_outcome, 1, now() - make_interval(hours => 24 - n)
FROM (VALUES (1,1434,1450,'win'), (2,1450,1434,'loss'), (3,1434,1360,'loss'), (4,1360,1300,'loss'),
  (5,1300,1300,'draw'), (6,1300,1150,'forfeit_loss'), (7,1150,1155,'forfeit_win')) AS log(n,before_rp,after_rp,outcome);

SELECT public.adjust_user_points(pg_temp.player(1), -50, 'ranked_wager_lock', jsonb_build_object('match_id', pg_temp.player(106)));
SELECT public.adjust_user_points(pg_temp.player(1), -20, 'ranked_wager_lock', jsonb_build_object('match_id', pg_temp.player(107)));
SELECT public.adjust_user_points(pg_temp.player(1), 20, 'ranked_wager_refund', jsonb_build_object('match_id', pg_temp.player(107)));
SELECT public.adjust_user_points(pg_temp.player(1), 10, 'ranked_wager_win', jsonb_build_object('match_id', pg_temp.player(107)));
SELECT public.adjust_user_points(pg_temp.player(1), 140, 'fixture_study_credit');

INSERT INTO public.battle_rooms (id, creator_id, opponent_id, winner_id, status, wager_points,
  creator_score, opponent_score, created_at, completed_at)
VALUES
  (pg_temp.player(200), pg_temp.player(1), pg_temp.player(2), pg_temp.player(1), 'completed', 20, 3, 2, now() - interval '1 hour', now()),
  (pg_temp.player(201), pg_temp.player(1), NULL, NULL, 'completed', 0, 0, 0, now() - interval '1 hour', now()),
  (pg_temp.player(202), pg_temp.player(1), pg_temp.player(2), pg_temp.player(1), 'completed', 20, 4, 1, now() - interval '2 hours', now() - interval '1 hour');

SELECT public.adjust_user_points(pg_temp.player(1), -20, 'battle_wager_lock', jsonb_build_object('room_id', pg_temp.player(200)));
SELECT public.adjust_user_points(pg_temp.player(1), 40, 'battle_win_payout', jsonb_build_object('room_id', pg_temp.player(200)));
SELECT public.adjust_user_points(pg_temp.player(1), -20, 'battle_wager_lock');
SELECT public.adjust_user_points(pg_temp.player(1), 40, 'battle_win_payout', jsonb_build_object('room_id', pg_temp.player(202)));

INSERT INTO public.battle_rooms (id, creator_id, status, v3_mode, v3_state)
VALUES (pg_temp.player(210), pg_temp.player(1), 'v3', 'private', 'private_room_waiting');
UPDATE public.battle_rooms SET v3_state = 'cancelled' WHERE id = pg_temp.player(210);

-- An unsettled reservation cannot reduce net earnings. Settle this match below
-- after confirming that the report reads only the previous completed outcomes.
INSERT INTO public.battle_rooms (id, creator_id, opponent_id, status, v3_mode, v3_state)
VALUES (pg_temp.player(220), pg_temp.player(1), pg_temp.player(2), 'v3', 'ranked', 'awaiting_acceptance');
SELECT set_config('request.jwt.claim.sub', pg_temp.player(2)::text, true);
SELECT public.respond_to_ranked_offer(pg_temp.player(220), true);
SELECT set_config('request.jwt.claim.sub', pg_temp.player(1)::text, true);
SELECT public.respond_to_ranked_offer(pg_temp.player(220), true);
SELECT pg_temp.check_result(EXISTS (SELECT 1 FROM battle_v3.battle_escrow
  WHERE match_id = pg_temp.player(220) AND user_id = pg_temp.player(1) AND released_at IS NULL AND amount > 0),
  'fixture has a real unsettled ranked debit');

SET LOCAL ROLE authenticated;
SELECT pg_temp.check_result((SELECT ranking_position = 13 AND highest_rating = 1450 AND highest_placed_rating = 1300
  AND wins = 2 AND losses = 4 AND draws = 1 AND matches_played = 7 AND net_ranked_coins = -40
  FROM public.get_ranked_player_profile()), 'caller position, badge peak and settled net coins are independent of the top page');
SELECT pg_temp.check_result((SELECT count(*) = 3 AND min(ranking_position) = 11 AND max(ranking_position) = 13
  FROM public.get_ranked_leaderboard(10,10)), 'the stable second leaderboard page includes the caller');
SELECT pg_temp.check_result((SELECT count(*) = 10 AND min(ranking_position) = 1 AND max(ranking_position) = 10
  AND bool_and(rating = 1430) AND bool_and(NOT to_jsonb(entry) ?| ARRAY['email','student_id','class_name'])
  FROM public.get_ranked_leaderboard(10,0) AS entry), 'unplaced players and sensitive profile fields are excluded');
SELECT pg_temp.check_result((SELECT user_id = pg_temp.player(3) AND ranking_position = 2
  FROM public.get_ranked_leaderboard(1,1)), 'tied RP uses the same ID ordering across pages');

SELECT pg_temp.check_result((SELECT match_id = pg_temp.player(107) AND rating_delta = 5 AND coin_delta = 10
  AND state = 'forfeited' AND outcome = 'forfeit_win'
  FROM public.get_battle_history('ranked',1,0,'win')), 'ranked win filter includes forfeits and preserves orphaned coin and RP records');
SELECT pg_temp.check_result((SELECT match_id = pg_temp.player(106) AND coin_delta = -50
  FROM public.get_battle_history('ranked',1,0,'loss')), 'loss filter includes a rated forfeit loss');
SELECT pg_temp.check_result((SELECT count(*) = 1 AND bool_and(outcome = 'draw')
  FROM public.get_battle_history('ranked',10,0,'draw')), 'draw filter works before paging');
SELECT pg_temp.check_result((SELECT match_id = pg_temp.player(200) AND mode = 'legacy' AND player_score = 3 AND opponent_score = 2
  AND rating_delta IS NULL AND coin_delta = 20
  FROM public.get_battle_history('legacy',1,0,'win')), 'legacy games with no start timestamp retain scores and evidenced MC');
SELECT pg_temp.check_result((SELECT match_id = pg_temp.player(202) AND rating_delta IS NULL AND coin_delta IS NULL
  FROM public.get_battle_history('legacy',1,1,'win')), 'legacy history leaves unverifiable changes blank');
SELECT pg_temp.check_result((SELECT count(*) = 1 AND bool_and(player_score IS NULL AND opponent_score IS NULL)
  FROM public.get_battle_history('legacy',10,0,'cancelled')), 'legacy prestart cancellations appear as cancellations with no final score');
SELECT pg_temp.check_result((SELECT count(*) = 1 AND bool_and(coin_delta IS NULL AND rating_delta IS NULL)
  FROM public.get_battle_history('private',10,0,'cancelled')), 'private cancellations never show competitive changes');

SELECT set_config('request.jwt.claim.sub', pg_temp.player(15)::text, true);
SELECT pg_temp.check_result((SELECT ranking_position IS NULL AND matches_played = 0 AND net_ranked_coins = 0 AND highest_placed_rating IS NULL
  FROM public.get_ranked_player_profile()), 'a zero-match user has no leaderboard position');
SELECT pg_temp.check_result(NOT EXISTS (SELECT 1 FROM public.get_battle_history(NULL,20,0,NULL)),
  'another account sees none of the caller’s results');
RESET ROLE;

SET LOCAL ROLE anon;
SELECT pg_temp.check_result(NOT has_function_privilege('public.get_ranked_player_profile()', 'EXECUTE')
  AND NOT has_function_privilege('public.get_battle_history(text,integer,integer,text)', 'EXECUTE'),
  'anonymous users cannot query the additional records endpoints');
RESET ROLE;

ROLLBACK;
