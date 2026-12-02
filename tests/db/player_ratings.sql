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

INSERT INTO auth.users (id, email) VALUES
  ('31111111-0000-4000-8000-000000000001', 'rating-beginner@example.test'),
  ('31111111-0000-4000-8000-000000000002', 'rating-placed@example.test');

SELECT pg_temp.assert_true((SELECT count(*) = 2 FROM battle_v3.player_ratings
  WHERE user_id IN ('31111111-0000-4000-8000-000000000001', '31111111-0000-4000-8000-000000000002')
    AND rating = 1000 AND highest_rating = 1000
    AND wins = 0 AND losses = 0 AND draws = 0 AND matches_played = 0 AND placement_matches_completed = 0
    AND current_win_streak = 0 AND longest_win_streak = 0 AND last_ranked_match_at IS NULL
    AND created_at IS NOT NULL AND updated_at IS NOT NULL
), 'signup initializes both accounts at 1000 RP with empty ranked stats');

UPDATE battle_v3.player_ratings
SET rating = 1600, highest_rating = 1600, wins = 5, matches_played = 5,
    placement_matches_completed = 5, current_win_streak = 5, longest_win_streak = 5, last_ranked_match_at = now()
WHERE user_id = '31111111-0000-4000-8000-000000000002';

INSERT INTO public.questions (id, question_text)
VALUES ('31111111-0000-4000-8000-000000000003', 'Ratings separation test question');

INSERT INTO public.answer_choices (id, question_id, choice_text, is_correct)
VALUES ('31111111-0000-4000-8000-000000000004', '31111111-0000-4000-8000-000000000003', 'Correct choice', true);

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '31111111-0000-4000-8000-000000000001', true);

SELECT pg_temp.assert_true((SELECT rating = 1000 AND placement_matches_completed = 0
  FROM public.get_player_rating()), 'the beginner can fetch their own RP and placement count');

DO $$
BEGIN
  UPDATE battle_v3.player_ratings SET rating = 1800
  WHERE user_id = auth.uid();
  RAISE EXCEPTION 'Player was able to edit their rating';
EXCEPTION WHEN insufficient_privilege THEN
  NULL;
END;
$$;

SELECT public.claim_daily_login();

INSERT INTO public.practice_sessions (id, user_id, total_questions, question_ids)
VALUES ('31111111-0000-4000-8000-000000000005', auth.uid(), 1, ARRAY['31111111-0000-4000-8000-000000000003'::uuid]);

INSERT INTO public.session_answers (session_id, question_id, selected_choice_id, is_correct)
VALUES ('31111111-0000-4000-8000-000000000005', '31111111-0000-4000-8000-000000000003', '31111111-0000-4000-8000-000000000004', true);

INSERT INTO public.exam_sessions (id, user_id, total_questions, correct_answers, completed_at)
VALUES ('31111111-0000-4000-8000-000000000006', auth.uid(), 1, 1, now());

INSERT INTO public.exam_answers (exam_session_id, question_id, selected_choice_id, is_correct)
VALUES ('31111111-0000-4000-8000-000000000006', '31111111-0000-4000-8000-000000000003', '31111111-0000-4000-8000-000000000004', true);

SELECT pg_temp.assert_true((SELECT rating = 1000 AND placement_matches_completed = 0
  FROM public.get_player_rating()), 'learning and daily login rewards leave rated progress unchanged');
SELECT pg_temp.assert_true((SELECT count(*) = 3 FROM public.point_ledger
  WHERE user_id = auth.uid() AND reason IN ('daily_login', 'practice_answer', 'mock_answer')),
  'coin activity still goes to the existing ledger');

SELECT set_config('request.jwt.claim.sub', '31111111-0000-4000-8000-000000000002', true);
SELECT pg_temp.assert_true((SELECT rating = 1600 AND placement_matches_completed = 5
  FROM public.get_player_rating()), 'the placed player receives their own distinct rating');

RESET ROLE;
SET LOCAL ROLE anon;
DO $$
BEGIN
  PERFORM public.get_player_rating();
  RAISE EXCEPTION 'Anonymous role was able to query rank';
EXCEPTION WHEN insufficient_privilege THEN
  NULL;
END;
$$;
RESET ROLE;

ROLLBACK;
