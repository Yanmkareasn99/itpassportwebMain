BEGIN;

-- A full wallet can receive a legitimate payout above the original integer limit.
-- Keep the wallet and ledger in place and widen only balances, not transaction deltas.
ALTER TABLE public.profile_points ALTER COLUMN balance TYPE bigint;
ALTER TABLE public.point_ledger ALTER COLUMN balance_after TYPE bigint;

DROP FUNCTION public.claim_daily_login();
DROP FUNCTION public.adjust_user_points(uuid, integer, text, jsonb);

CREATE OR REPLACE FUNCTION public.adjust_user_points(target_user_id uuid, point_delta int, point_reason text, point_metadata jsonb DEFAULT '{}'::jsonb)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  new_balance bigint;
BEGIN
  INSERT INTO public.profile_points (user_id, balance)
  VALUES (target_user_id, 0)
  ON CONFLICT (user_id) DO NOTHING;

  UPDATE public.profile_points
  SET balance = balance + point_delta,
      updated_at = now()
  WHERE user_id = target_user_id
    AND balance + point_delta >= 0
  RETURNING balance INTO new_balance;

  IF new_balance IS NULL THEN
    RAISE EXCEPTION 'Insufficient points';
  END IF;

  INSERT INTO public.point_ledger (user_id, delta, reason, balance_after, metadata)
  VALUES (target_user_id, point_delta, point_reason, new_balance, point_metadata);

  RETURN new_balance;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.adjust_user_points(uuid, integer, text, jsonb) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.claim_daily_login()
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  current_user_id uuid := auth.uid();
  award_date date := (now() AT TIME ZONE 'Asia/Tokyo')::date;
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

  IF last_awarded_on = award_date THEN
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

REVOKE EXECUTE ON FUNCTION public.claim_daily_login() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_daily_login() TO authenticated;

-- Legacy matchmaking still reads the same wallet during the phased rollout.
-- Its behavior is unchanged apart from the wider balance reads.
CREATE OR REPLACE FUNCTION public.find_battle_match(
  wager integer,
  requested_question_count integer,
  requested_seconds_per_question integer
)
RETURNS public.battle_rooms
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  current_user_id uuid := auth.uid();
  opponent_user_id uuid;
  current_balance bigint;
  opponent_balance bigint;
  selected_question_ids uuid[];
  matched_room public.battle_rooms;
  new_room_id uuid := gen_random_uuid();
BEGIN
  IF current_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;
  IF wager IS NULL OR wager < 0 THEN
    RAISE EXCEPTION 'Wager must be a non-negative integer';
  END IF;
  IF requested_question_count IS NULL OR requested_question_count NOT BETWEEN 1 AND 20 THEN
    RAISE EXCEPTION 'Question count must be between 1 and 20';
  END IF;
  IF requested_seconds_per_question IS NULL OR requested_seconds_per_question NOT BETWEEN 5 AND 300 THEN
    RAISE EXCEPTION 'Time per question must be between 5 and 300 seconds';
  END IF;

  -- Return a match created by another searcher before doing any new queue work.
  SELECT * INTO matched_room
  FROM public.battle_rooms
  WHERE status = 'active'
    AND (creator_id = current_user_id OR opponent_id = current_user_id)
  ORDER BY started_at DESC NULLS LAST
  LIMIT 1;
  IF matched_room.id IS NOT NULL THEN
    DELETE FROM public.battle_matchmaking_queue WHERE user_id = current_user_id;
    RETURN matched_room;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.battle_rooms
    WHERE creator_id = current_user_id AND status = 'waiting'
  ) THEN
    RAISE EXCEPTION 'Cancel your waiting battle room before finding a match';
  END IF;

  INSERT INTO public.profile_points (user_id, balance)
  VALUES (current_user_id, 0)
  ON CONFLICT (user_id) DO NOTHING;

  SELECT balance INTO current_balance
  FROM public.profile_points
  WHERE user_id = current_user_id;
  IF current_balance < wager THEN
    DELETE FROM public.battle_matchmaking_queue WHERE user_id = current_user_id;
    RAISE EXCEPTION 'Insufficient points';
  END IF;

  DELETE FROM public.battle_matchmaking_queue
  WHERE created_at <= now() - interval '15 minutes';

  -- Serialize matchmaking decisions. This prevents the same user from being
  -- matched twice by concurrent tabs, even if those tabs chose different rules.
  PERFORM pg_advisory_xact_lock(hashtextextended('battle-matchmaking', 0));

  -- A concurrent poll or opponent may have matched this user while this call
  -- waited for the pool lock. Re-check to guarantee one active match per user.
  SELECT * INTO matched_room
  FROM public.battle_rooms
  WHERE status = 'active'
    AND (creator_id = current_user_id OR opponent_id = current_user_id)
  ORDER BY started_at DESC NULLS LAST
  LIMIT 1;
  IF matched_room.id IS NOT NULL THEN
    DELETE FROM public.battle_matchmaking_queue WHERE user_id = current_user_id;
    RETURN matched_room;
  END IF;

  SELECT queue.user_id INTO opponent_user_id
  FROM public.battle_matchmaking_queue AS queue
  LEFT JOIN public.profile_points AS points ON points.user_id = queue.user_id
  WHERE queue.user_id <> current_user_id
    AND queue.wager_points = wager
    AND queue.question_count = requested_question_count
    AND queue.seconds_per_question = requested_seconds_per_question
    AND queue.heartbeat_at >= now() - interval '10 seconds'
    AND (wager = 0 OR COALESCE(points.balance, 0) >= wager)
    AND NOT EXISTS (
      SELECT 1 FROM public.battle_rooms AS active_room
      WHERE active_room.status = 'active'
        AND (active_room.creator_id = queue.user_id OR active_room.opponent_id = queue.user_id)
    )
  ORDER BY random()
  LIMIT 1
  FOR UPDATE OF queue SKIP LOCKED;

  IF opponent_user_id IS NULL THEN
    INSERT INTO public.battle_matchmaking_queue (
      user_id,
      wager_points,
      question_count,
      seconds_per_question,
      heartbeat_at
    )
    VALUES (
      current_user_id,
      wager,
      requested_question_count,
      requested_seconds_per_question,
      now()
    )
    ON CONFLICT (user_id) DO UPDATE SET
      wager_points = EXCLUDED.wager_points,
      question_count = EXCLUDED.question_count,
      seconds_per_question = EXCLUDED.seconds_per_question,
      heartbeat_at = now();
    RETURN NULL;
  END IF;

  -- Lock both balances in a stable order, then verify again immediately before
  -- taking either wager. Any failure rolls the entire match back atomically.
  PERFORM 1
  FROM public.profile_points
  WHERE user_id IN (current_user_id, opponent_user_id)
  ORDER BY user_id
  FOR UPDATE;

  SELECT balance INTO current_balance
  FROM public.profile_points
  WHERE user_id = current_user_id;
  SELECT balance INTO opponent_balance
  FROM public.profile_points
  WHERE user_id = opponent_user_id;

  IF current_balance < wager THEN
    DELETE FROM public.battle_matchmaking_queue WHERE user_id = current_user_id;
    RAISE EXCEPTION 'Insufficient points';
  END IF;
  IF opponent_balance < wager THEN
    DELETE FROM public.battle_matchmaking_queue WHERE user_id = opponent_user_id;
    INSERT INTO public.battle_matchmaking_queue (
      user_id, wager_points, question_count, seconds_per_question, heartbeat_at
    ) VALUES (
      current_user_id, wager, requested_question_count, requested_seconds_per_question, now()
    )
    ON CONFLICT (user_id) DO UPDATE SET heartbeat_at = now();
    RETURN NULL;
  END IF;

  SELECT ARRAY(
    SELECT id FROM public.questions
    ORDER BY random()
    LIMIT requested_question_count
  ) INTO selected_question_ids;

  IF COALESCE(array_length(selected_question_ids, 1), 0) < requested_question_count THEN
    RAISE EXCEPTION 'Not enough battle questions available for the selected count';
  END IF;

  IF wager > 0 THEN
    PERFORM public.adjust_user_points(
      opponent_user_id,
      -wager,
      'battle_wager_lock',
      jsonb_build_object('room_id', new_room_id, 'matchmaking', true)
    );
    PERFORM public.adjust_user_points(
      current_user_id,
      -wager,
      'battle_wager_lock',
      jsonb_build_object('room_id', new_room_id, 'matchmaking', true)
    );
  END IF;

  INSERT INTO public.battle_rooms (
    id,
    creator_id,
    opponent_id,
    status,
    wager_points,
    question_ids,
    time_per_question_seconds,
    started_at
  ) VALUES (
    new_room_id,
    opponent_user_id,
    current_user_id,
    'active',
    wager,
    selected_question_ids,
    requested_seconds_per_question,
    now()
  )
  RETURNING * INTO matched_room;

  DELETE FROM public.battle_matchmaking_queue
  WHERE user_id IN (current_user_id, opponent_user_id);

  RETURN matched_room;
END;
$$;

COMMIT;
