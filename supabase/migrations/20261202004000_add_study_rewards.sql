BEGIN;

INSERT INTO public.point_settings (key, value) VALUES ('daily_login_points', 100)
ON CONFLICT (key) DO NOTHING;

INSERT INTO public.point_settings (key, value) VALUES
  ('practice_correct_points', 10), ('practice_wrong_points', 0),
  ('mock_correct_points', 15), ('mock_wrong_points', 0)
ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now();

INSERT INTO public.point_settings (key, value) VALUES
  ('daily_study_goal_questions', 10), ('daily_study_goal_points', 50), ('study_streak_bonus_points', 300)
ON CONFLICT (key) DO NOTHING;

ALTER TABLE public.point_settings ADD CONSTRAINT incorrect_study_reward_is_zero
  CHECK (key NOT IN ('practice_wrong_points', 'mock_wrong_points') OR value = 0),
  ADD CONSTRAINT daily_study_goal_target_is_positive
  CHECK (key <> 'daily_study_goal_questions' OR value > 0);

CREATE TABLE battle_v3.economy_reward_claims (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  question_id uuid NOT NULL,
  activity text NOT NULL CHECK (activity IN ('practice', 'mock')),
  claimed_at timestamptz NOT NULL,
  PRIMARY KEY (user_id, activity, question_id)
);

-- Preserve previous correct-answer payouts as consumed claims. Legacy payouts did
-- not store authoritative correctness, so they are used only to prevent repeat payment.
INSERT INTO battle_v3.economy_reward_claims (user_id, question_id, activity, claimed_at)
SELECT ledger.user_id, question.id,
  CASE WHEN ledger.reason = 'practice_answer' THEN 'practice' ELSE 'mock' END,
  min(ledger.created_at)
FROM public.point_ledger AS ledger
JOIN public.questions AS question ON question.id::text = ledger.metadata->>'question_id'
WHERE ledger.reason IN ('practice_answer', 'mock_answer') AND ledger.delta > 0
  AND ledger.metadata->'is_correct' = 'true'::jsonb
GROUP BY ledger.user_id, question.id, ledger.reason;

CREATE TABLE battle_v3.player_daily_goals (
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  study_date date NOT NULL,
  target integer NOT NULL CHECK (target > 0),
  questions_answered integer NOT NULL DEFAULT 0 CHECK (questions_answered >= 0),
  completed_at timestamptz,
  streak_days integer NOT NULL DEFAULT 0 CHECK (streak_days >= 0),
  PRIMARY KEY (user_id, study_date),
  CHECK ((completed_at IS NULL AND streak_days = 0) OR
    (completed_at IS NOT NULL AND questions_answered >= target AND streak_days > 0))
);

CREATE TABLE battle_v3.daily_study_questions (
  user_id uuid NOT NULL,
  study_date date NOT NULL,
  question_id uuid NOT NULL,
  PRIMARY KEY (user_id, study_date, question_id),
  FOREIGN KEY (user_id, study_date) REFERENCES battle_v3.player_daily_goals ON DELETE CASCADE
);

ALTER TABLE battle_v3.economy_reward_claims ENABLE ROW LEVEL SECURITY;
ALTER TABLE battle_v3.player_daily_goals ENABLE ROW LEVEL SECURITY;
ALTER TABLE battle_v3.daily_study_questions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE battle_v3.economy_reward_claims, battle_v3.player_daily_goals, battle_v3.daily_study_questions
  FROM PUBLIC, anon, authenticated;

CREATE FUNCTION battle_v3.lock_study_wallet(player uuid)
RETURNS void LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  INSERT INTO public.profile_points (user_id) VALUES (player) ON CONFLICT (user_id) DO NOTHING;
  PERFORM 1 FROM public.profile_points WHERE user_id = player FOR UPDATE;
END;
$$;

-- Callers hold the player's wallet lock before choosing studied_at and recording activity.
CREATE FUNCTION battle_v3.record_study_answer(player uuid, question uuid, activity_name text, correct boolean, studied_at timestamptz)
RETURNS TABLE (coins_awarded integer, reward_status text)
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  today date := (studied_at AT TIME ZONE 'Asia/Tokyo')::date;
  goal battle_v3.player_daily_goals;
  streak integer;
  daily_coins integer;
  streak_coins integer;
BEGIN
  coins_awarded := 0;
  reward_status := 'incorrect';

  IF correct THEN
    INSERT INTO battle_v3.economy_reward_claims (user_id, question_id, activity, claimed_at)
    VALUES (player, question, activity_name, studied_at) ON CONFLICT DO NOTHING;

    IF FOUND THEN
      coins_awarded := public.get_point_setting(CASE WHEN activity_name = 'practice' THEN 'practice_correct_points' ELSE 'mock_correct_points' END);
      reward_status := 'earned';
      IF coins_awarded > 0 THEN
        PERFORM public.adjust_user_points(player, coins_awarded, activity_name || '_answer',
          jsonb_build_object('question_id', question, 'is_correct', true));
      END IF;
    ELSE
      reward_status := 'already_claimed';
    END IF;
  END IF;

  INSERT INTO battle_v3.player_daily_goals (user_id, study_date, target)
  VALUES (player, today, public.get_point_setting('daily_study_goal_questions')) ON CONFLICT DO NOTHING;

  INSERT INTO battle_v3.daily_study_questions (user_id, study_date, question_id)
  VALUES (player, today, question) ON CONFLICT DO NOTHING;

  IF FOUND THEN
    UPDATE battle_v3.player_daily_goals SET questions_answered = questions_answered + 1
    WHERE user_id = player AND study_date = today RETURNING * INTO goal;

    IF goal.completed_at IS NULL AND goal.questions_answered >= goal.target THEN
      SELECT streak_days INTO streak FROM battle_v3.player_daily_goals
      WHERE user_id = player AND study_date = today - 1 AND completed_at IS NOT NULL;
      streak := coalesce(streak, 0) + 1;

      UPDATE battle_v3.player_daily_goals SET completed_at = studied_at, streak_days = streak
      WHERE user_id = player AND study_date = today;

      daily_coins := public.get_point_setting('daily_study_goal_points');
      IF daily_coins > 0 THEN
        PERFORM public.adjust_user_points(player, daily_coins, 'daily_study_goal', jsonb_build_object('study_date', today));
      END IF;

      IF streak % 7 = 0 THEN
        streak_coins := public.get_point_setting('study_streak_bonus_points');
        IF streak_coins > 0 THEN
          PERFORM public.adjust_user_points(player, streak_coins, 'study_streak_bonus',
            jsonb_build_object('study_date', today, 'streak_days', streak));
        END IF;
      END IF;
    END IF;
  END IF;

  RETURN NEXT;
END;
$$;

ALTER TABLE public.session_answers
  ADD COLUMN study_coins integer NOT NULL DEFAULT 0 CHECK (study_coins >= 0),
  ADD COLUMN study_reward_status text CHECK (study_reward_status IN ('earned', 'already_claimed', 'incorrect', 'ineligible'));

DROP TRIGGER session_answer_points_trigger ON public.session_answers;
DROP TRIGGER exam_answer_points_trigger ON public.exam_answers;
REVOKE EXECUTE ON FUNCTION public.award_practice_answer_points(), public.award_exam_answer_points() FROM PUBLIC, anon, authenticated;

-- The app inserts answers and reads history. Keep recorded answers immutable to clients.
REVOKE UPDATE, DELETE ON public.session_answers FROM PUBLIC, anon, authenticated;

CREATE FUNCTION battle_v3.grade_practice_answer()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  attempt public.practice_sessions;
BEGIN
  SELECT * INTO attempt FROM public.practice_sessions
  WHERE id = NEW.session_id AND user_id = auth.uid() FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Practice session unavailable' USING ERRCODE = '42501'; END IF;

  SELECT choice.is_correct INTO NEW.is_correct FROM public.answer_choices AS choice
  WHERE choice.id = NEW.selected_choice_id AND choice.question_id = NEW.question_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Answer choice does not belong to this question' USING ERRCODE = '22023'; END IF;

  NEW.answered_at := clock_timestamp();
  NEW.study_coins := 0;
  NEW.study_reward_status := CASE
    WHEN NEW.question_id = ANY(attempt.question_ids) AND attempt.completed_at IS NULL THEN NULL
    ELSE 'ineligible'
  END;
  RETURN NEW;
END;
$$;

CREATE FUNCTION battle_v3.reward_practice_answer()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  player uuid := auth.uid();
  studied_at timestamptz;
  reward record;
BEGIN
  IF NEW.study_reward_status IS NOT NULL THEN RETURN NEW; END IF;

  PERFORM battle_v3.lock_study_wallet(player);
  studied_at := clock_timestamp();
  SELECT * INTO reward FROM battle_v3.record_study_answer(player, NEW.question_id, 'practice', NEW.is_correct, studied_at);

  UPDATE public.session_answers SET study_coins = reward.coins_awarded,
    study_reward_status = reward.reward_status, answered_at = studied_at
  WHERE id = NEW.id;
  RETURN NEW;
END;
$$;

CREATE TRIGGER grade_practice_answer BEFORE INSERT ON public.session_answers
  FOR EACH ROW EXECUTE FUNCTION battle_v3.grade_practice_answer();

-- AFTER INSERT ensures a skipped or failed insert cannot earn a study reward.
CREATE TRIGGER reward_practice_answer AFTER INSERT ON public.session_answers
  FOR EACH ROW EXECUTE FUNCTION battle_v3.reward_practice_answer();

CREATE FUNCTION public.submit_study_practice_answer(target_session uuid, target_question uuid, target_choice uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  attempt public.practice_sessions;
  answer public.session_answers;
  answer_id uuid;
BEGIN
  SELECT * INTO attempt FROM public.practice_sessions
  WHERE id = target_session AND user_id = auth.uid() FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Practice session unavailable' USING ERRCODE = '42501'; END IF;
  IF (target_question = ANY(attempt.question_ids)) IS NOT TRUE THEN
    RAISE EXCEPTION 'Question does not belong to this practice session' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO answer FROM public.session_answers
  WHERE session_id = target_session AND question_id = target_question AND selected_choice_id IS NOT NULL
  ORDER BY answered_at DESC, id DESC LIMIT 1;

  IF NOT FOUND THEN
    INSERT INTO public.session_answers (session_id, question_id, selected_choice_id)
    VALUES (target_session, target_question, target_choice) RETURNING id INTO answer_id;
    SELECT * INTO STRICT answer FROM public.session_answers WHERE id = answer_id;
  END IF;

  RETURN jsonb_build_object('choice_id', answer.selected_choice_id, 'is_correct', coalesce(answer.is_correct, false),
    'coins_awarded', answer.study_coins, 'reward_status', coalesce(answer.study_reward_status, 'ineligible'));
END;
$$;

CREATE FUNCTION public.has_earned_practice_reward(target_question uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM battle_v3.economy_reward_claims
    WHERE user_id = auth.uid() AND question_id = target_question AND activity = 'practice');
$$;

CREATE FUNCTION public.get_study_goal_status()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH calendar AS (SELECT (now() AT TIME ZONE 'Asia/Tokyo')::date AS today)
  SELECT jsonb_build_object('study_date', calendar.today,
    'target', coalesce(goal.target, public.get_point_setting('daily_study_goal_questions')),
    'answered', coalesce(goal.questions_answered, 0), 'completed', goal.completed_at IS NOT NULL,
    'streak_days', coalesce(nullif(goal.streak_days, 0), previous.streak_days, 0))
  FROM calendar
  LEFT JOIN battle_v3.player_daily_goals AS goal ON goal.user_id = auth.uid() AND goal.study_date = calendar.today
  LEFT JOIN battle_v3.player_daily_goals AS previous ON previous.user_id = auth.uid() AND previous.study_date = calendar.today - 1
  WHERE auth.uid() IS NOT NULL;
$$;

REVOKE EXECUTE ON FUNCTION battle_v3.lock_study_wallet(uuid), battle_v3.record_study_answer(uuid, uuid, text, boolean, timestamptz),
  battle_v3.grade_practice_answer(), battle_v3.reward_practice_answer(), public.submit_study_practice_answer(uuid, uuid, uuid),
  public.has_earned_practice_reward(uuid), public.get_study_goal_status() FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.submit_study_practice_answer(uuid, uuid, uuid),
  public.has_earned_practice_reward(uuid), public.get_study_goal_status() TO authenticated;

CREATE OR REPLACE FUNCTION public.claim_daily_login()
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  current_user_id uuid := auth.uid();
  award_date date;
  last_awarded_on date;
  balance_after bigint;
  daily_points int;
BEGIN
  IF current_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  INSERT INTO public.profile_points (user_id, balance, last_daily_awarded_on)
  VALUES (current_user_id, 0, NULL)
  ON CONFLICT (user_id) DO NOTHING;

  -- Keep this lock until the transaction finishes. A simultaneous claim for
  -- the same user waits here, then observes the date written by the first one.
  SELECT balance, last_daily_awarded_on
  INTO balance_after, last_awarded_on
  FROM public.profile_points
  WHERE user_id = current_user_id
  FOR UPDATE;

  -- Determine the date only after acquiring the wallet lock, including at midnight.
  award_date := (clock_timestamp() AT TIME ZONE 'Asia/Tokyo')::date;
  IF last_awarded_on >= award_date THEN
    RETURN balance_after;
  END IF;

  daily_points := public.get_point_setting('daily_login_points');
  balance_after := public.adjust_user_points(
    current_user_id,
    daily_points,
    'daily_login',
    jsonb_build_object('award_date', award_date)
  );

  UPDATE public.profile_points
  SET last_daily_awarded_on = award_date,
      updated_at = now()
  WHERE user_id = current_user_id;

  RETURN balance_after;
END;
$$;

COMMIT;
