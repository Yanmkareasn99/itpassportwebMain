BEGIN;

-- The legacy exam tables remain the source for study history. This private row
-- records the server-issued question set and makes completion replayable.
CREATE TABLE battle_v3.mock_reward_attempts (
  exam_id uuid PRIMARY KEY REFERENCES public.exam_sessions(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  question_ids uuid[] NOT NULL CHECK (cardinality(question_ids) > 0),
  deadline_at timestamptz NOT NULL,
  result jsonb
);

CREATE INDEX mock_reward_attempts_user_idx ON battle_v3.mock_reward_attempts (user_id);
ALTER TABLE battle_v3.mock_reward_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE battle_v3.mock_reward_attempts FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.can_write_legacy_mock(target_exam uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT NOT EXISTS (SELECT 1 FROM battle_v3.mock_reward_attempts WHERE exam_id = target_exam AND user_id = auth.uid());
$$;

-- Older clients can continue saving their own legacy attempts. Server-issued
-- attempts and answers are completed through the grading RPC only.
CREATE POLICY exam_session_legacy_update ON public.exam_sessions AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (public.can_write_legacy_mock(id)) WITH CHECK (public.can_write_legacy_mock(id));
CREATE POLICY exam_session_legacy_delete ON public.exam_sessions AS RESTRICTIVE FOR DELETE TO authenticated
  USING (public.can_write_legacy_mock(id));
CREATE POLICY exam_answer_legacy_insert ON public.exam_answers AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (public.can_write_legacy_mock(exam_session_id));
CREATE POLICY exam_answer_legacy_update ON public.exam_answers AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (public.can_write_legacy_mock(exam_session_id)) WITH CHECK (public.can_write_legacy_mock(exam_session_id));
CREATE POLICY exam_answer_legacy_delete ON public.exam_answers AS RESTRICTIVE FOR DELETE TO authenticated
  USING (public.can_write_legacy_mock(exam_session_id));

CREATE FUNCTION public.start_study_mock_exam()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  player uuid := auth.uid();
  rules public.mock_exam_settings;
  assigned_questions uuid[];
  attempt_id uuid;
  started_at timestamptz;
BEGIN
  IF player IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501'; END IF;
  SELECT * INTO rules FROM public.mock_exam_settings WHERE id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Mock exam settings unavailable' USING ERRCODE = '55000'; END IF;

  SELECT ARRAY(
    SELECT question.id FROM public.questions AS question
    WHERE EXISTS (SELECT 1 FROM public.answer_choices AS choice WHERE choice.question_id = question.id AND choice.is_correct)
    ORDER BY random() LIMIT rules.question_count
  ) INTO assigned_questions;

  IF cardinality(assigned_questions) < rules.question_count THEN
    RAISE EXCEPTION 'This exam requires % questions, but only % are available. Please ask an administrator to add questions or reduce the exam question count.',
      rules.question_count, cardinality(assigned_questions) USING ERRCODE = '55000';
  END IF;

  started_at := clock_timestamp();
  INSERT INTO public.exam_sessions (user_id, total_questions, allowed_time_seconds, passing_score_percent, created_at)
  VALUES (player, rules.question_count, rules.duration_minutes * 60, rules.passing_score_percent, started_at)
  RETURNING id INTO attempt_id;

  INSERT INTO battle_v3.mock_reward_attempts (exam_id, user_id, question_ids, deadline_at)
  VALUES (attempt_id, player, assigned_questions, started_at + make_interval(mins => rules.duration_minutes));

  RETURN jsonb_build_object('exam_id', attempt_id, 'question_ids', assigned_questions, 'question_count', rules.question_count,
    'duration_minutes', rules.duration_minutes, 'passing_score_percent', rules.passing_score_percent,
    'deadline_at', started_at + make_interval(mins => rules.duration_minutes), 'server_time', clock_timestamp());
END;
$$;

CREATE FUNCTION public.complete_study_mock_exam(target_exam uuid, submitted_answers jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  player uuid := auth.uid();
  attempt battle_v3.mock_reward_attempts;
  submitted_at timestamptz;
  studied_at timestamptz;
  eligible boolean;
  submitted_count integer;
  answer_count integer;
  correct_count integer := 0;
  correct_answer_ids uuid[] := ARRAY[]::uuid[];
  rewarded_coins bigint := 0;
  unavailable_rewards integer := 0;
  exam_time integer;
  answer record;
  reward record;
  saved_result jsonb;
BEGIN
  SELECT * INTO attempt FROM battle_v3.mock_reward_attempts
  WHERE exam_id = target_exam AND user_id = player FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Mock exam attempt unavailable' USING ERRCODE = '42501'; END IF;
  IF attempt.result IS NOT NULL THEN RETURN attempt.result; END IF;
  IF jsonb_typeof(submitted_answers) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Expected mock exam answers by question ID' USING ERRCODE = '22023';
  END IF;
  SELECT count(*) INTO submitted_count FROM jsonb_object_keys(submitted_answers);
  IF submitted_count > cardinality(attempt.question_ids)
    OR submitted_count <> (SELECT count(DISTINCT key::uuid) FROM jsonb_object_keys(submitted_answers) AS entries(key)) THEN
    RAISE EXCEPTION 'Mock exam requires distinct assigned questions' USING ERRCODE = '22023';
  END IF;

  submitted_at := clock_timestamp();
  eligible := submitted_at <= attempt.deadline_at + interval '15 seconds';
  PERFORM battle_v3.lock_study_wallet(player);
  studied_at := clock_timestamp();

  INSERT INTO public.exam_answers (exam_session_id, question_id, selected_choice_id, is_correct, answered_at)
  SELECT target_exam, submitted.key::uuid, choice.id, choice.is_correct, studied_at
  FROM jsonb_each_text(submitted_answers) AS submitted
  JOIN public.answer_choices AS choice ON choice.id = submitted.value::uuid AND choice.question_id = submitted.key::uuid
  WHERE submitted.key::uuid = ANY(attempt.question_ids);

  GET DIAGNOSTICS answer_count = ROW_COUNT;
  IF answer_count <> submitted_count THEN
    RAISE EXCEPTION 'An answer does not belong to this mock exam' USING ERRCODE = '22023';
  END IF;

  FOR answer IN SELECT question_id, is_correct FROM public.exam_answers WHERE exam_session_id = target_exam ORDER BY question_id
  LOOP
    IF answer.is_correct THEN
      correct_count := correct_count + 1;
      correct_answer_ids := array_append(correct_answer_ids, answer.question_id);
    END IF;
    IF eligible THEN
      SELECT * INTO reward FROM battle_v3.record_study_answer(player, answer.question_id, 'mock', answer.is_correct, studied_at);
      rewarded_coins := rewarded_coins + reward.coins_awarded;
      unavailable_rewards := unavailable_rewards + (reward.reward_status = 'already_claimed')::integer;
    END IF;
  END LOOP;

  UPDATE public.exam_sessions SET correct_answers = correct_count, completed_at = studied_at,
    time_taken_seconds = least(allowed_time_seconds, greatest(0, floor(extract(epoch FROM (submitted_at - created_at)))::integer))
  WHERE id = target_exam RETURNING time_taken_seconds INTO STRICT exam_time;

  saved_result := jsonb_build_object('correct_answers', correct_count, 'correct_question_ids', correct_answer_ids,
    'time_taken_seconds', exam_time, 'coins_awarded', rewarded_coins, 'already_rewarded', unavailable_rewards, 'eligible', eligible,
    'selected_answers', (SELECT coalesce(jsonb_object_agg(question_id, selected_choice_id), '{}'::jsonb)
      FROM public.exam_answers WHERE exam_session_id = target_exam));
  UPDATE battle_v3.mock_reward_attempts SET result = saved_result WHERE exam_id = target_exam;
  RETURN saved_result;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.can_write_legacy_mock(uuid), public.start_study_mock_exam(),
  public.complete_study_mock_exam(uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.can_write_legacy_mock(uuid), public.start_study_mock_exam(),
  public.complete_study_mock_exam(uuid, jsonb) TO authenticated;

COMMIT;
