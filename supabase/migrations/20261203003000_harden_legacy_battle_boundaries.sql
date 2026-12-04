BEGIN;

ALTER TABLE battle_v3.settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA battle_v3 FROM PUBLIC, anon, authenticated;

REVOKE ALL ON public.battle_rooms, public.battle_answers, public.profile_points, public.point_ledger,
  public.battle_matchmaking_queue, public.point_settings FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.battle_rooms, public.battle_answers, public.profile_points, public.point_ledger,
  public.point_settings TO authenticated;
GRANT UPDATE (value, updated_at) ON public.point_settings TO authenticated;

DROP POLICY insert_battle_rooms ON public.battle_rooms;
DROP POLICY update_battle_rooms ON public.battle_rooms;
DROP POLICY delete_battle_rooms ON public.battle_rooms;
ALTER POLICY select_battle_rooms ON public.battle_rooms TO authenticated
  USING (status = 'waiting' OR auth.uid() IN (creator_id, opponent_id));
ALTER POLICY select_participant_battle_answers ON public.battle_answers TO authenticated
  USING (EXISTS (
    SELECT 1 FROM public.battle_rooms AS room WHERE room.id = battle_answers.room_id
      AND room.v3_mode IS NULL AND auth.uid() IN (room.creator_id, room.opponent_id)
  ));

CREATE INDEX legacy_wager_room_debit_idx
  ON public.point_ledger ((metadata->>'room_id'), user_id)
  WHERE reason = 'battle_wager_lock';
CREATE INDEX legacy_wager_room_credit_idx ON public.point_ledger ((metadata->>'room_id'))
  WHERE reason IN ('battle_win_payout', 'battle_draw_refund', 'battle_cancel_refund', 'battle_expired_refund', 'battle_abandoned_refund');
CREATE INDEX legacy_wager_unlinked_debit_idx
  ON public.point_ledger (user_id, created_at, delta)
  WHERE reason = 'battle_wager_lock' AND metadata->>'room_id' IS NULL;
CREATE INDEX legacy_wager_room_created_idx
  ON public.battle_rooms (creator_id, created_at, wager_points)
  WHERE v3_mode IS NULL AND wager_points > 0;

CREATE FUNCTION battle_v3.lock_legacy_room(target_room_id uuid)
RETURNS public.battle_rooms LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  room public.battle_rooms;
BEGIN
  SELECT * INTO room FROM public.battle_rooms
  WHERE id = target_room_id AND v3_mode IS NULL AND auth.uid() IN (creator_id, opponent_id)
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Battle room is unavailable' USING ERRCODE = '42501'; END IF;
  RETURN room;
END;
$$;

-- Earlier hosts were debited in the same transaction that inserted the room.
-- Match an unlinked debit only when both sides of that historical lookup are unambiguous.
CREATE FUNCTION battle_v3.has_legacy_wager_debit(room public.battle_rooms, player uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT room.v3_mode IS NULL AND room.wager_points > 0 AND player IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.point_ledger WHERE metadata->>'room_id' = room.id::text
      AND reason IN ('battle_win_payout', 'battle_draw_refund', 'battle_cancel_refund', 'battle_expired_refund', 'battle_abandoned_refund')
  ) AND (
    EXISTS (
      SELECT 1 FROM public.point_ledger WHERE user_id = player
        AND reason = 'battle_wager_lock' AND metadata->>'room_id' = room.id::text AND delta = -room.wager_points
    )
    OR (player = room.creator_id AND (SELECT count(*) FROM public.point_ledger
      WHERE user_id = player AND reason = 'battle_wager_lock' AND metadata->>'room_id' IS NULL
        AND created_at = room.created_at AND delta = -room.wager_points) = 1
      AND NOT EXISTS (
        SELECT 1 FROM public.battle_rooms AS other WHERE other.v3_mode IS NULL
          AND (other.creator_id, other.created_at, other.wager_points) = (player, room.created_at, room.wager_points)
          AND other.id <> room.id
      )
    )
  );
$$;

CREATE FUNCTION battle_v3.release_legacy_wager(room public.battle_rooms, refund_reason text)
RETURNS void LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  creator_funded boolean;
  opponent_funded boolean;
  ledger_details jsonb := jsonb_build_object('room_id', room.id);
BEGIN
  IF room.v3_mode IS NOT NULL OR room.status <> 'completed' OR room.wager_points = 0 THEN RETURN; END IF;
  creator_funded := battle_v3.has_legacy_wager_debit(room, room.creator_id);
  opponent_funded := room.opponent_id IS DISTINCT FROM room.creator_id
    AND battle_v3.has_legacy_wager_debit(room, room.opponent_id);
  IF NOT creator_funded AND NOT opponent_funded THEN RETURN; END IF;

  PERFORM 1 FROM public.profile_points WHERE user_id IN (room.creator_id, room.opponent_id)
  ORDER BY user_id FOR UPDATE;
  IF creator_funded AND opponent_funded AND room.winner_id IS NOT NULL THEN
    IF room.abandoning_user_id IS NOT NULL AND refund_reason = 'battle_abandoned_refund' THEN
      ledger_details := ledger_details || jsonb_build_object('abandoned_user_id', room.abandoning_user_id);
    END IF;
    IF room.wager_points <= 1073741823 THEN
      PERFORM public.adjust_user_points(room.winner_id, room.wager_points * 2, 'battle_win_payout', ledger_details);
    ELSE
      -- Old clients could stake any positive integer. Balances are wider than ledger deltas.
      PERFORM public.adjust_user_points(room.winner_id, room.wager_points, 'battle_win_payout', ledger_details);
      PERFORM public.adjust_user_points(room.winner_id, room.wager_points, 'battle_win_payout', ledger_details);
    END IF;
  ELSE
    IF creator_funded THEN
      PERFORM public.adjust_user_points(room.creator_id, room.wager_points, refund_reason, ledger_details);
    END IF;
    IF opponent_funded THEN
      PERFORM public.adjust_user_points(room.opponent_id, room.wager_points, refund_reason, ledger_details);
    END IF;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_point_setting(setting_key text)
RETURNS integer LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT coalesce((SELECT value FROM public.point_settings WHERE key = setting_key), 0);
$$;

CREATE OR REPLACE FUNCTION public.expire_stale_battle_rooms()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  room public.battle_rooms;
  expired_count integer := 0;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501'; END IF;
  FOR room IN
    SELECT * FROM public.battle_rooms WHERE v3_mode IS NULL AND status = 'waiting'
      AND created_at <= now() - interval '15 minutes'
    ORDER BY creator_id, id FOR UPDATE SKIP LOCKED
  LOOP
    UPDATE public.battle_rooms SET status = 'completed', completed_at = now(), winner_id = NULL
    WHERE id = room.id RETURNING * INTO room;
    PERFORM battle_v3.release_legacy_wager(room, 'battle_expired_refund');
    expired_count := expired_count + 1;
  END LOOP;
  RETURN expired_count;
END;
$$;

CREATE OR REPLACE FUNCTION battle_v3.create_battle_room(wager integer, question_count integer, seconds_per_question integer)
RETURNS public.battle_rooms LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  player uuid := auth.uid();
  room public.battle_rooms;
  selected_question_ids uuid[];
BEGIN
  IF player IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501'; END IF;
  IF wager IS NULL OR wager < 0 THEN RAISE EXCEPTION 'Wager must be a non-negative integer'; END IF;
  IF question_count IS NULL OR question_count NOT BETWEEN 1 AND 20 THEN
    RAISE EXCEPTION 'Question count must be between 1 and 20';
  END IF;
  IF seconds_per_question IS NULL OR seconds_per_question NOT BETWEEN 5 AND 300 THEN
    RAISE EXCEPTION 'Time per question must be between 5 and 300 seconds';
  END IF;
  PERFORM public.expire_stale_battle_rooms();
  IF EXISTS (SELECT 1 FROM public.battle_rooms WHERE creator_id = player AND status = 'waiting') THEN
    RAISE EXCEPTION 'You already have a waiting battle room';
  END IF;

  SELECT ARRAY(SELECT id FROM public.questions ORDER BY random() LIMIT question_count) INTO selected_question_ids;
  IF cardinality(selected_question_ids) <> question_count THEN
    RAISE EXCEPTION 'Not enough battle questions available for the selected count';
  END IF;
  INSERT INTO public.battle_rooms (creator_id, status, wager_points, question_ids, time_per_question_seconds)
  VALUES (player, 'waiting', wager, selected_question_ids, seconds_per_question) RETURNING * INTO room;
  IF wager > 0 THEN
    PERFORM public.adjust_user_points(player, -wager, 'battle_wager_lock', jsonb_build_object('room_id', room.id));
  END IF;
  RETURN room;
END;
$$;

CREATE OR REPLACE FUNCTION battle_v3.join_battle_room(target_room_id uuid)
RETURNS public.battle_rooms LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  player uuid := auth.uid();
  room public.battle_rooms;
BEGIN
  IF player IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501'; END IF;
  PERFORM public.expire_stale_battle_rooms();
  SELECT * INTO room FROM public.battle_rooms
  WHERE id = target_room_id AND v3_mode IS NULL AND status = 'waiting' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Battle room is no longer available'; END IF;
  IF room.creator_id = player THEN RAISE EXCEPTION 'You cannot join your own room'; END IF;
  IF room.opponent_id IS NOT NULL OR room.winner_id IS NOT NULL OR cardinality(room.question_ids) = 0
    OR (room.wager_points > 0 AND NOT battle_v3.has_legacy_wager_debit(room, room.creator_id)) THEN
    RAISE EXCEPTION 'Battle room is no longer available' USING ERRCODE = '55000';
  END IF;

  IF room.wager_points > 0 THEN
    PERFORM public.adjust_user_points(player, -room.wager_points, 'battle_wager_lock', jsonb_build_object('room_id', room.id));
  END IF;
  UPDATE public.battle_rooms SET opponent_id = player, status = 'active', started_at = now()
  WHERE id = room.id RETURNING * INTO room;
  RETURN room;
END;
$$;

CREATE FUNCTION battle_v3.legacy_answer_totals(room public.battle_rooms)
RETURNS TABLE (creator_count integer, opponent_count integer, creator_score integer, opponent_score integer)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT count(*) FILTER (WHERE user_id = room.creator_id)::integer,
    count(*) FILTER (WHERE user_id = room.opponent_id)::integer,
    count(*) FILTER (WHERE user_id = room.creator_id AND is_correct)::integer,
    count(*) FILTER (WHERE user_id = room.opponent_id AND is_correct)::integer
  FROM public.battle_answers WHERE room_id = room.id AND question_id = ANY(room.question_ids);
$$;

CREATE OR REPLACE FUNCTION public.submit_battle_answer(target_room_id uuid, target_question_id uuid, selected_choice uuid)
RETURNS public.battle_rooms LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  room public.battle_rooms := battle_v3.lock_legacy_room(target_room_id);
  correct boolean := false;
BEGIN
  IF room.status <> 'active' OR room.opponent_id IS NULL THEN RAISE EXCEPTION 'Battle room is not active'; END IF;
  IF (target_question_id = ANY(room.question_ids)) IS NOT TRUE THEN
    RAISE EXCEPTION 'Question is not part of this battle' USING ERRCODE = '22023';
  END IF;
  IF selected_choice IS NOT NULL THEN
    SELECT is_correct INTO correct FROM public.answer_choices
    WHERE id = selected_choice AND question_id = target_question_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Choice is not part of this question' USING ERRCODE = '22023'; END IF;
  END IF;
  INSERT INTO public.battle_answers (room_id, user_id, question_id, selected_choice_id, is_correct)
  VALUES (room.id, auth.uid(), target_question_id, selected_choice, correct)
  ON CONFLICT (room_id, user_id, question_id) DO NOTHING;
  IF FOUND THEN
    UPDATE public.battle_rooms AS battle SET creator_score = totals.creator_score, opponent_score = totals.opponent_score
    FROM battle_v3.legacy_answer_totals(room) AS totals WHERE battle.id = room.id RETURNING battle.* INTO room;
  END IF;
  RETURN room;
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_battle_room(target_room_id uuid)
RETURNS public.battle_rooms LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  room public.battle_rooms := battle_v3.lock_legacy_room(target_room_id);
  totals record;
  question_count integer := cardinality(room.question_ids);
BEGIN
  IF room.status = 'completed' THEN RETURN room; END IF;
  IF room.status <> 'active' OR room.opponent_id IS NULL OR room.creator_id = room.opponent_id OR question_count = 0 THEN
    RAISE EXCEPTION 'Battle room is not active' USING ERRCODE = '55000';
  END IF;
  SELECT * INTO totals FROM battle_v3.legacy_answer_totals(room);
  IF totals.creator_count <> question_count OR totals.opponent_count <> question_count THEN
    RAISE EXCEPTION 'Both players must finish before settlement' USING ERRCODE = '55000';
  END IF;
  UPDATE public.battle_rooms SET status = 'completed', completed_at = now(),
    creator_score = totals.creator_score, opponent_score = totals.opponent_score,
    winner_id = CASE WHEN totals.creator_score > totals.opponent_score THEN room.creator_id
      WHEN totals.opponent_score > totals.creator_score THEN room.opponent_id END
  WHERE id = room.id RETURNING * INTO room;
  PERFORM battle_v3.release_legacy_wager(room, 'battle_draw_refund');
  RETURN room;
END;
$$;

CREATE OR REPLACE FUNCTION public.cancel_battle_room(target_room_id uuid)
RETURNS public.battle_rooms LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  room public.battle_rooms := battle_v3.lock_legacy_room(target_room_id);
BEGIN
  IF room.creator_id <> auth.uid() THEN
    RAISE EXCEPTION 'Only the room creator can cancel this room' USING ERRCODE = '42501';
  END IF;
  IF room.status <> 'waiting' THEN RAISE EXCEPTION 'Only waiting rooms can be cancelled'; END IF;
  UPDATE public.battle_rooms SET status = 'completed', completed_at = now(), winner_id = NULL
  WHERE id = room.id RETURNING * INTO room;
  PERFORM battle_v3.release_legacy_wager(room, 'battle_cancel_refund');
  RETURN room;
END;
$$;

CREATE OR REPLACE FUNCTION public.settle_battle_abandonment(target_room_id uuid, require_expired boolean DEFAULT false)
RETURNS public.battle_rooms LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  room public.battle_rooms;
BEGIN
  SELECT * INTO STRICT room FROM public.battle_rooms WHERE id = target_room_id AND v3_mode IS NULL FOR UPDATE;
  IF room.status <> 'active' OR room.abandoning_user_id IS NULL
    OR (require_expired AND room.abandonment_deadline_at > now()) THEN RETURN room; END IF;
  UPDATE public.battle_rooms SET status = 'completed', completed_at = now(),
    winner_id = CASE
      WHEN room.creator_id = room.opponent_id THEN NULL
      WHEN room.abandoning_user_id = room.creator_id THEN room.opponent_id
      ELSE room.creator_id
    END
  WHERE id = room.id RETURNING * INTO room;
  PERFORM battle_v3.release_legacy_wager(room, 'battle_abandoned_refund');
  RETURN room;
END;
$$;

CREATE OR REPLACE FUNCTION public.leave_active_battle_room(target_room_id uuid)
RETURNS public.battle_rooms LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  room public.battle_rooms := battle_v3.lock_legacy_room(target_room_id);
  player uuid := auth.uid();
BEGIN
  IF room.status <> 'active' THEN RAISE EXCEPTION 'Battle room is not active'; END IF;
  IF room.abandoning_user_id = player THEN RETURN room; END IF;
  IF room.abandoning_user_id IS NOT NULL THEN RAISE EXCEPTION 'Your opponent has already left this battle'; END IF;
  UPDATE public.battle_rooms SET abandoning_user_id = player, abandonment_deadline_at = now() + interval '3 minutes'
  WHERE id = room.id RETURNING * INTO room;
  RETURN room;
END;
$$;

CREATE OR REPLACE FUNCTION public.rejoin_active_battle_room(target_room_id uuid)
RETURNS public.battle_rooms LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  room public.battle_rooms := battle_v3.lock_legacy_room(target_room_id);
BEGIN
  IF room.status = 'completed' THEN RETURN room; END IF;
  IF room.status <> 'active' OR room.abandoning_user_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'You do not have a battle waiting to be rejoined';
  END IF;
  IF room.abandonment_deadline_at <= now() THEN RETURN public.settle_battle_abandonment(room.id, true); END IF;
  UPDATE public.battle_rooms SET abandoning_user_id = NULL, abandonment_deadline_at = NULL
  WHERE id = room.id RETURNING * INTO room;
  RETURN room;
END;
$$;

CREATE OR REPLACE FUNCTION public.abandon_active_battle_room(target_room_id uuid)
RETURNS public.battle_rooms LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  room public.battle_rooms := battle_v3.lock_legacy_room(target_room_id);
BEGIN
  IF room.status = 'completed' THEN RETURN room; END IF;
  IF room.status <> 'active' OR room.abandoning_user_id IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Leave the battle before abandoning it';
  END IF;
  RETURN public.settle_battle_abandonment(room.id, false);
END;
$$;

CREATE OR REPLACE FUNCTION public.expire_abandoned_battle_rooms()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  player uuid := auth.uid();
  stale_room_id uuid;
  settled_room public.battle_rooms;
  expired_count integer := 0;
BEGIN
  IF player IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501'; END IF;
  FOR stale_room_id IN
    SELECT id FROM public.battle_rooms
    WHERE v3_mode IS NULL AND status = 'active' AND player IN (creator_id, opponent_id)
      AND abandoning_user_id IS NOT NULL AND abandonment_deadline_at <= now()
    ORDER BY id FOR UPDATE SKIP LOCKED
  LOOP
    settled_room := public.settle_battle_abandonment(stale_room_id, true);
    IF settled_room.status = 'completed' THEN expired_count := expired_count + 1; END IF;
  END LOOP;
  RETURN expired_count;
END;
$$;

ALTER FUNCTION public.create_battle_room(integer, integer) SET search_path = '';
ALTER FUNCTION public.find_battle_match(integer, integer, integer) SET search_path = '';

REVOKE EXECUTE ON FUNCTION public.adjust_user_points(uuid, integer, text, jsonb),
  public.settle_battle_abandonment(uuid, boolean), public.award_practice_answer_points(), public.award_exam_answer_points()
  FROM PUBLIC, anon, authenticated, service_role;
REVOKE EXECUTE ON FUNCTION battle_v3.lock_legacy_room(uuid), battle_v3.has_legacy_wager_debit(public.battle_rooms, uuid),
  battle_v3.release_legacy_wager(public.battle_rooms, text), battle_v3.legacy_answer_totals(public.battle_rooms)
  FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.get_point_setting(text), public.claim_daily_login(),
  public.create_battle_room(integer, integer), public.create_battle_room(integer, integer, integer),
  public.find_battle_match(integer, integer, integer), public.cancel_battle_matchmaking(),
  public.join_battle_room(uuid), public.submit_battle_answer(uuid, uuid, uuid), public.complete_battle_room(uuid),
  public.cancel_battle_room(uuid), public.leave_active_battle_room(uuid), public.rejoin_active_battle_room(uuid),
  public.abandon_active_battle_room(uuid), public.expire_stale_battle_rooms(), public.expire_abandoned_battle_rooms(),
  public.get_battle_rankings(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_point_setting(text), public.claim_daily_login(),
  public.create_battle_room(integer, integer), public.create_battle_room(integer, integer, integer),
  public.find_battle_match(integer, integer, integer), public.cancel_battle_matchmaking(),
  public.join_battle_room(uuid), public.submit_battle_answer(uuid, uuid, uuid), public.complete_battle_room(uuid),
  public.cancel_battle_room(uuid), public.leave_active_battle_room(uuid), public.rejoin_active_battle_room(uuid),
  public.abandon_active_battle_room(uuid), public.expire_stale_battle_rooms(), public.expire_abandoned_battle_rooms(),
  public.get_battle_rankings(integer) TO authenticated;

COMMIT;
