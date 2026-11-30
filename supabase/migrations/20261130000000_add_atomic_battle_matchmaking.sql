BEGIN;

CREATE TABLE IF NOT EXISTS public.battle_matchmaking_queue (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  wager_points integer NOT NULL CHECK (wager_points >= 0),
  question_count integer NOT NULL CHECK (question_count BETWEEN 1 AND 20),
  seconds_per_question integer NOT NULL CHECK (seconds_per_question BETWEEN 5 AND 300),
  created_at timestamptz NOT NULL DEFAULT now(),
  heartbeat_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.battle_matchmaking_queue ENABLE ROW LEVEL SECURITY;

-- Queue rows are intentionally private. Clients interact only through the
-- security-definer functions below, so they cannot choose or inspect opponents.
REVOKE ALL ON public.battle_matchmaking_queue FROM PUBLIC, anon, authenticated;

CREATE INDEX IF NOT EXISTS battle_matchmaking_queue_search_idx
  ON public.battle_matchmaking_queue (
    wager_points,
    question_count,
    seconds_per_question,
    heartbeat_at
  );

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
  current_balance integer;
  opponent_balance integer;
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

CREATE OR REPLACE FUNCTION public.cancel_battle_matchmaking()
RETURNS public.battle_rooms
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  current_user_id uuid := auth.uid();
  matched_room public.battle_rooms;
BEGIN
  IF current_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  DELETE FROM public.battle_matchmaking_queue WHERE user_id = current_user_id;

  -- A match may have committed just before cancellation acquired its row lock.
  -- Return it so the client starts the already-funded battle instead of hiding it.
  SELECT * INTO matched_room
  FROM public.battle_rooms
  WHERE status = 'active'
    AND (creator_id = current_user_id OR opponent_id = current_user_id)
  ORDER BY started_at DESC NULLS LAST
  LIMIT 1;
  RETURN matched_room;
END;
$$;

REVOKE ALL ON FUNCTION public.find_battle_match(integer, integer, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.cancel_battle_matchmaking() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.find_battle_match(integer, integer, integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_battle_matchmaking() TO authenticated;

COMMIT;
