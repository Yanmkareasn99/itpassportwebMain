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

CREATE FUNCTION pg_temp.question_no(idx integer)
RETURNS uuid LANGUAGE sql IMMUTABLE AS $$ SELECT md5('study-question-' || idx)::uuid $$;

CREATE FUNCTION pg_temp.choice_no(idx integer, correct boolean)
RETURNS uuid LANGUAGE sql IMMUTABLE AS $$ SELECT md5('study-choice-' || idx || ':' || correct::text)::uuid $$;

INSERT INTO auth.users (id, email) VALUES
  ('71111111-0000-4000-8000-000000000001', 'study-learner@example.test'),
  ('71111111-0000-4000-8000-000000000002', 'study-streak@example.test');

INSERT INTO public.questions (id, question_text)
SELECT pg_temp.question_no(idx), 'Reward fixture question ' || idx FROM generate_series(1, 12) AS idx;
INSERT INTO public.answer_choices (id, question_id, choice_text, is_correct)
SELECT pg_temp.choice_no(idx, correct), pg_temp.question_no(idx), 'Fixture choice ' || correct, correct
FROM generate_series(1, 12) AS idx CROSS JOIN (VALUES (true), (false)) AS choices(correct);

UPDATE public.mock_exam_settings SET question_count = 12, duration_minutes = 1 WHERE id;
SELECT pg_temp.assert_true(public.get_point_setting('practice_correct_points') = 10
  AND public.get_point_setting('mock_correct_points') = 15 AND public.get_point_setting('daily_study_goal_questions') = 10,
  'targeted default point settings are migrated');

WITH sets AS (SELECT array_agg(pg_temp.question_no(idx)) AS questions FROM generate_series(1, 10) AS idx)
INSERT INTO public.practice_sessions (id, user_id, total_questions, question_ids)
SELECT identifier, '71111111-0000-4000-8000-000000000001', 10, questions FROM sets CROSS JOIN (VALUES
  ('72222222-0000-4000-8000-000000000001'::uuid), ('72222222-0000-4000-8000-000000000002'::uuid),
  ('72222222-0000-4000-8000-000000000003'::uuid)
) AS attempts(identifier);

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claim.sub', '71111111-0000-4000-8000-000000000001', true);

DO $$
DECLARE
  practice constant uuid := '72222222-0000-4000-8000-000000000001';
  practice_again constant uuid := '72222222-0000-4000-8000-000000000002';
  review constant uuid := '72222222-0000-4000-8000-000000000003';
  fake_exam constant uuid := '73333333-0000-4000-8000-000000000001';
  legacy_answer constant uuid := '74444444-0000-4000-8000-000000000001';
  result jsonb;
  result_after_retry jsonb;
  assigned jsonb;
  exam uuid;
  selections jsonb;
BEGIN
  result := public.submit_study_practice_answer(practice, pg_temp.question_no(1), pg_temp.choice_no(1, false));
  PERFORM pg_temp.assert_true(result->>'is_correct' = 'false' AND result->>'coins_awarded' = '0', 'incorrect practice earns zero');
  result_after_retry := public.submit_study_practice_answer(practice, pg_temp.question_no(1), pg_temp.choice_no(1, true));
  PERFORM pg_temp.assert_true(result_after_retry = result, 'a retry returns exactly the first saved answer');
  PERFORM pg_temp.assert_true(public.get_study_goal_status()->>'answered' = '1', 'wrong genuine answers advance progress once');

  PERFORM pg_temp.expect_error(format('SELECT public.submit_study_practice_answer(%L,%L,%L)', practice, pg_temp.question_no(11), pg_temp.choice_no(11, true)), '22023');
  PERFORM pg_temp.expect_error(format('SELECT public.submit_study_practice_answer(%L,%L,%L)', practice, pg_temp.question_no(2), pg_temp.choice_no(3, true)), '22023');

  INSERT INTO public.session_answers (id, session_id, question_id, selected_choice_id, is_correct, answered_at, study_coins, study_reward_status)
  VALUES (legacy_answer, practice, pg_temp.question_no(2), pg_temp.choice_no(2, false), true, '2000-01-01', 999, 'earned');
  PERFORM pg_temp.assert_true((SELECT is_correct = false AND study_coins = 0 AND answered_at > now() - interval '1 minute'
    FROM public.session_answers WHERE id = legacy_answer), 'the legacy insert grades and dates answers on the server');

  INSERT INTO public.session_answers (id, session_id, question_id, selected_choice_id)
  VALUES (legacy_answer, practice, pg_temp.question_no(3), pg_temp.choice_no(3, true)) ON CONFLICT DO NOTHING;
  PERFORM pg_temp.assert_true(public.get_study_goal_status()->>'answered' = '2'
    AND NOT public.has_earned_practice_reward(pg_temp.question_no(3)), 'a skipped insert cannot earn money or progress');

  result := public.submit_study_practice_answer(practice_again, pg_temp.question_no(1), pg_temp.choice_no(1, true));
  PERFORM pg_temp.assert_true(result->>'coins_awarded' = '10' AND result->>'is_correct' = 'true', 'the first correct practice answer earns 10 MC');
  result := public.submit_study_practice_answer(review, upper(pg_temp.question_no(1)::text)::uuid, pg_temp.choice_no(1, true));
  PERFORM pg_temp.assert_true(result->>'reward_status' = 'already_claimed' AND result->>'coins_awarded' = '0'
    AND public.has_earned_practice_reward(pg_temp.question_no(1)), 'a canonical question pays only once across sessions');

  assigned := public.start_study_mock_exam();
  exam := (assigned->>'exam_id')::uuid;
  PERFORM pg_temp.assert_true(jsonb_array_length(assigned->'question_ids') = 12, 'the server assigns the configured number of questions');
  UPDATE public.exam_sessions SET completed_at = now(), correct_answers = 12 WHERE id = exam;
  PERFORM pg_temp.assert_true(NOT FOUND, 'a client cannot directly complete a server-issued exam');
  PERFORM pg_temp.expect_error(format('INSERT INTO public.exam_answers (exam_session_id, question_id, selected_choice_id, is_correct) VALUES (%L,%L,%L,true)',
    exam, pg_temp.question_no(1), pg_temp.choice_no(1, true)), '42501');
  PERFORM pg_temp.expect_error(format('SELECT public.complete_study_mock_exam(%L,%L::jsonb)', exam,
    jsonb_build_object(pg_temp.question_no(2)::text, pg_temp.choice_no(4, true))), '22023');
  PERFORM pg_temp.expect_error(format('SELECT public.complete_study_mock_exam(%L,%L::jsonb)', exam,
    jsonb_build_object(pg_temp.question_no(1)::text, pg_temp.choice_no(1, true), upper(pg_temp.question_no(1)::text), pg_temp.choice_no(1, true))), '22023');
  PERFORM pg_temp.assert_true(NOT EXISTS (SELECT 1 FROM public.exam_answers WHERE exam_session_id = exam), 'invalid submissions persist no exam answers');

  SELECT jsonb_object_agg(pg_temp.question_no(idx)::text, pg_temp.choice_no(idx, idx IN (1, 3))) INTO selections
  FROM generate_series(1, 10) AS idx;
  result := public.complete_study_mock_exam(exam, selections);
  result_after_retry := public.complete_study_mock_exam(exam, '{}'::jsonb);
  PERFORM pg_temp.assert_true(result->>'correct_answers' = '2' AND result->>'coins_awarded' = '30'
    AND result->>'eligible' = 'true' AND result_after_retry = result, 'a completed mock awards the first two correct mock answers and retries replay the result');
  PERFORM pg_temp.assert_true(public.get_study_goal_status()->>'answered' = '10' AND public.get_study_goal_status()->>'completed' = 'true',
    'practice and mock share one distinct Tokyo-day goal');
  PERFORM pg_temp.assert_true((SELECT balance = 90 FROM public.profile_points WHERE user_id = auth.uid())
    AND (SELECT count(*) = 1 FROM public.point_ledger WHERE user_id = auth.uid() AND reason = 'daily_study_goal'), '10 + 30 + 50 MC is earned exactly once');

  exam := (public.start_study_mock_exam()->>'exam_id')::uuid;
  result := public.complete_study_mock_exam(exam, jsonb_build_object(pg_temp.question_no(1)::text, pg_temp.choice_no(1, true)));
  PERFORM pg_temp.assert_true(result->>'coins_awarded' = '0' AND result->>'already_rewarded' = '1', 'a second completed exam cannot repeat the canonical reward');

  INSERT INTO public.exam_sessions (id, user_id, total_questions, correct_answers, completed_at) VALUES (fake_exam, auth.uid(), 1, 1, now());
  INSERT INTO public.exam_answers (exam_session_id, question_id, selected_choice_id, is_correct)
  VALUES (fake_exam, pg_temp.question_no(12), pg_temp.choice_no(12, true), true);
  PERFORM pg_temp.expect_error(format('SELECT public.complete_study_mock_exam(%L,%L::jsonb)', fake_exam, '{}'::jsonb), '42501');
  PERFORM pg_temp.assert_true(public.get_study_goal_status()->>'answered' = '10'
    AND (SELECT balance = 90 FROM public.profile_points WHERE user_id = auth.uid()), 'legacy mock history cannot issue coins or goal credit');
END;
$$;

RESET ROLE;

DO $$
DECLARE
  learner constant uuid := '71111111-0000-4000-8000-000000000001';
  streak_user constant uuid := '71111111-0000-4000-8000-000000000002';
  exam uuid;
  result jsonb;
  idx integer;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', learner::text, true);
  exam := (public.start_study_mock_exam()->>'exam_id')::uuid;
  UPDATE battle_v3.mock_reward_attempts SET deadline_at = clock_timestamp() - interval '30 seconds' WHERE exam_id = exam;
  result := public.complete_study_mock_exam(exam, jsonb_build_object(pg_temp.question_no(11)::text, pg_temp.choice_no(11, true)));
  PERFORM pg_temp.assert_true(result->>'eligible' = 'false' AND result->>'coins_awarded' = '0' AND result->>'correct_answers' = '1'
    AND public.get_study_goal_status()->>'answered' = '10', 'a late mock submission remains reviewable and earns no reward');

  UPDATE public.point_settings SET value = 1 WHERE key = 'daily_study_goal_questions';
  PERFORM battle_v3.lock_study_wallet(streak_user);
  FOR idx IN 0..20 LOOP
    PERFORM battle_v3.record_study_answer(streak_user, pg_temp.question_no(2), 'practice', false,
      (date '2026-09-01' + idx + time '00:30:00') AT TIME ZONE 'Asia/Tokyo');
    PERFORM battle_v3.record_study_answer(streak_user, pg_temp.question_no(2), 'mock', false,
      (date '2026-09-01' + idx + time '01:00:00') AT TIME ZONE 'Asia/Tokyo');
  END LOOP;
  PERFORM battle_v3.record_study_answer(streak_user, pg_temp.question_no(2), 'practice', false, '2026-09-22 15:00:00+00');
  PERFORM pg_temp.assert_true((SELECT array_agg((metadata->>'streak_days')::int ORDER BY (metadata->>'study_date')) = ARRAY[7,14,21]
    AND sum(delta) = 900 FROM public.point_ledger WHERE user_id = streak_user AND reason = 'study_streak_bonus'), 'only days 7, 14 and 21 pay streak bonuses');
  PERFORM pg_temp.assert_true((SELECT streak_days = 1 AND questions_answered = 1 FROM battle_v3.player_daily_goals
    WHERE user_id = streak_user AND study_date = date '2026-09-23'), 'a missed Japan-calendar day resets the streak');
  PERFORM pg_temp.assert_true((SELECT count(*) = 22 AND sum(delta) = 1100 FROM public.point_ledger
    WHERE user_id = streak_user AND reason = 'daily_study_goal'), 'each distinct completed day pays one reward');
END;
$$;

ROLLBACK;
