BEGIN;

ALTER TABLE battle_v3.battle_escrow
  ADD COLUMN IF NOT EXISTS balance_before bigint,
  ADD COLUMN IF NOT EXISTS balance_after bigint;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conrelid = 'battle_v3.battle_escrow'::regclass AND conname = 'battle_escrow_balance_before_check') THEN
    ALTER TABLE battle_v3.battle_escrow ADD CONSTRAINT battle_escrow_balance_before_check CHECK (balance_before >= 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conrelid = 'battle_v3.battle_escrow'::regclass AND conname = 'battle_escrow_balance_after_check') THEN
    ALTER TABLE battle_v3.battle_escrow ADD CONSTRAINT battle_escrow_balance_after_check CHECK (balance_after >= 0);
  END IF;
END;
$$;

-- Older zero-coin reservations have no debit entry. Older losers have no settlement credit.
-- Fill missing snapshots only where the ledger records a balance.
WITH opening AS (
  SELECT metadata->>'match_id' AS match_id, user_id, balance_after - delta AS balance
  FROM public.point_ledger WHERE reason = 'ranked_wager_lock'
), closing AS (
  SELECT metadata->>'match_id' AS match_id, user_id, max(balance_after) AS balance
  FROM public.point_ledger WHERE reason IN ('ranked_wager_win', 'ranked_wager_refund') GROUP BY 1, 2
), snapshots AS (
  SELECT hold.match_id, hold.user_id, coalesce(hold.balance_before, opening.balance) AS balance_before,
    coalesce(hold.balance_after, CASE WHEN hold.released_at IS NOT NULL THEN closing.balance END) AS balance_after
  FROM battle_v3.battle_escrow AS hold
  LEFT JOIN opening ON opening.match_id = hold.match_id::text AND opening.user_id = hold.user_id
  LEFT JOIN closing ON closing.match_id = hold.match_id::text AND closing.user_id = hold.user_id
  WHERE opening.balance IS NOT NULL OR closing.balance IS NOT NULL
)
UPDATE battle_v3.battle_escrow AS hold
SET balance_before = snapshots.balance_before, balance_after = snapshots.balance_after
FROM snapshots
WHERE (hold.match_id, hold.user_id) = (snapshots.match_id, snapshots.user_id)
  AND (hold.balance_before, hold.balance_after) IS DISTINCT FROM (snapshots.balance_before, snapshots.balance_after);

CREATE OR REPLACE FUNCTION battle_v3.capture_ranked_wallet_before()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  SELECT balance INTO STRICT NEW.balance_before FROM public.profile_points WHERE user_id = NEW.user_id;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER capture_ranked_wallet_before BEFORE INSERT ON battle_v3.battle_escrow
  FOR EACH ROW EXECUTE FUNCTION battle_v3.capture_ranked_wallet_before();

CREATE OR REPLACE FUNCTION battle_v3.capture_ranked_wallet_after()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  UPDATE battle_v3.battle_escrow AS hold SET balance_after = wallet.balance
  FROM public.profile_points AS wallet
  WHERE hold.match_id = NEW.id AND hold.user_id = wallet.user_id AND hold.released_at IS NOT NULL;
  RETURN NEW;
END;
$$;

-- Capture after both escrow releases and their ledger credits have succeeded.
CREATE OR REPLACE TRIGGER zz_snapshot_ranked_wallets AFTER UPDATE OF v3_state ON public.battle_rooms
  FOR EACH ROW WHEN (NEW.v3_mode = 'ranked' AND NEW.v3_state IN ('completed', 'forfeited', 'cancelled', 'expired'))
  EXECUTE FUNCTION battle_v3.capture_ranked_wallet_after();

CREATE OR REPLACE FUNCTION public.get_battle_player_stats()
RETURNS TABLE (rating integer, placement_matches_completed integer, wins integer, losses integer,
  matches_played integer, current_win_streak integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT rating, placement_matches_completed, wins, losses, matches_played, current_win_streak
  FROM battle_v3.player_ratings WHERE user_id = auth.uid();
$$;

CREATE OR REPLACE FUNCTION battle_v3.battle_player_presentation(target_player uuid, snapshot_rating integer, snapshot_placements integer)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT jsonb_build_object('avatar_url', profile.avatar_url,
    'rating', coalesce(snapshot_rating, rating.rating),
    'placements', coalesce(snapshot_placements, rating.placement_matches_completed))
  FROM battle_v3.player_ratings AS rating
  LEFT JOIN public.profiles AS profile ON profile.id = rating.user_id
  WHERE rating.user_id = target_player;
$$;

CREATE OR REPLACE FUNCTION battle_v3.online_battle_summary(room public.battle_rooms, viewer uuid)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'duration_seconds', greatest(0, floor(extract(epoch FROM (
      coalesce(CASE WHEN room.v3_state = 'completed' THEN rounds.last_lock END, room.completed_at) - room.started_at
    )))),
    'correct', rounds.correct,
    'incorrect', rounds.incorrect,
    'unanswered', rounds.unanswered,
    'rp_before', history.rating_before,
    'rp_after', history.rating_after,
    'placements_before', CASE WHEN history.match_id IS NOT NULL THEN
      CASE WHEN viewer = room.creator_id THEN offer.creator_placement ELSE offer.opponent_placement END END,
    'placements_after', CASE WHEN history.match_id IS NOT NULL THEN least(5,
      CASE WHEN viewer = room.creator_id THEN offer.creator_placement ELSE offer.opponent_placement END
        + (room.v3_state = 'completed')::integer) END,
    'mc_before', hold.balance_before,
    'mc_after', CASE WHEN hold.released_at IS NOT NULL THEN hold.balance_after END
  )
  FROM (
    SELECT max(round.locked_at) AS last_lock, count(*) FILTER (WHERE answer.is_correct) AS correct,
      count(*) FILTER (WHERE answer.is_correct IS FALSE) AS incorrect,
      count(*) FILTER (WHERE answer.user_id IS NULL) AS unanswered
    FROM battle_v3.rounds AS round LEFT JOIN battle_v3.round_answers AS answer
      ON (answer.match_id, answer.round_number, answer.user_id) = (round.match_id, round.round_number, viewer)
    WHERE round.match_id = room.id AND round.locked_at IS NOT NULL
  ) AS rounds
  LEFT JOIN battle_v3.rating_history AS history ON history.match_id = room.id AND history.user_id = viewer
  LEFT JOIN battle_v3.ranked_wager_offers AS offer ON offer.match_id = room.id
  LEFT JOIN battle_v3.battle_escrow AS hold ON hold.match_id = room.id AND hold.user_id = viewer
  WHERE room.v3_state IN ('completed', 'forfeited', 'cancelled', 'expired');
$$;

DO $$
BEGIN
  IF to_regprocedure('battle_v3.online_battle_recovery_payload(public.battle_rooms, uuid, text, timestamptz)') IS NULL THEN
    ALTER FUNCTION battle_v3.online_battle_view(public.battle_rooms, uuid, text, timestamptz)
      RENAME TO online_battle_recovery_payload;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION battle_v3.online_battle_view(room public.battle_rooms, viewer uuid, requested_language text, checked_at timestamptz)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT battle_v3.online_battle_recovery_payload(room, viewer, requested_language, checked_at) ||
    jsonb_build_object(
      'player', battle_v3.battle_player_presentation(viewer,
        CASE WHEN sides.is_creator THEN snapshot.creator_rating ELSE snapshot.opponent_rating END,
        CASE WHEN sides.is_creator THEN offer.creator_placement ELSE offer.opponent_placement END),
      'opponent', battle_v3.battle_player_presentation(sides.opponent,
        CASE WHEN sides.is_creator THEN snapshot.opponent_rating ELSE snapshot.creator_rating END,
        CASE WHEN sides.is_creator THEN offer.opponent_placement ELSE offer.creator_placement END),
      'summary', battle_v3.online_battle_summary(room, viewer)
    )
  FROM (SELECT viewer = room.creator_id AS is_creator,
    CASE WHEN viewer = room.creator_id THEN room.opponent_id ELSE room.creator_id END AS opponent) AS sides
  LEFT JOIN battle_v3.ranked_rating_snapshots AS snapshot ON snapshot.match_id = room.id
  LEFT JOIN battle_v3.ranked_wager_offers AS offer ON offer.match_id = room.id
  WHERE viewer IN (room.creator_id, room.opponent_id);
$$;

CREATE OR REPLACE FUNCTION public.get_online_battle_review(target_match_id uuid, display_language text DEFAULT 'ja')
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  viewer uuid := auth.uid();
  room public.battle_rooms;
  opponent uuid;
BEGIN
  SELECT * INTO room FROM public.battle_rooms WHERE id = target_match_id AND v3_mode IS NOT NULL
    AND viewer IN (creator_id, opponent_id) AND v3_state IN ('completed', 'forfeited', 'cancelled', 'expired');
  IF NOT FOUND THEN RAISE EXCEPTION 'Battle review is unavailable' USING ERRCODE = '42501'; END IF;
  opponent := CASE WHEN viewer = room.creator_id THEN room.opponent_id ELSE room.creator_id END;

  RETURN (
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'round_number', round.round_number,
      'question', jsonb_build_object('id', round.question_token, 'question_number', round.round_number,
        'question_text', CASE WHEN choices.translated THEN round.question_localizations->>display_language ELSE round.question_text END,
        'image_url', round.image_url, 'media_prompt', CASE WHEN choices.translated THEN round.question_text END,
        'choices', CASE WHEN choices.translated THEN choices.localized ELSE choices.canonical END),
      'player_choice_id', player_answer.choice_token,
      'opponent_choice_id', opponent_answer.choice_token,
      'explanation', coalesce(round.explanations->>display_language, round.explanations->>'ja', round.explanations->>'default')
    ) ORDER BY round.round_number), '[]'::jsonb)
    FROM battle_v3.rounds AS round
    CROSS JOIN LATERAL (
      SELECT round.question_localizations ? display_language AND bool_and(choice.choice_localizations ? display_language) AS translated,
        jsonb_agg(payload.media || jsonb_build_object('choice_text', choice.choice_text) ORDER BY choice.display_order) AS canonical,
        jsonb_agg(payload.media || jsonb_build_object('choice_text', choice.choice_localizations->>display_language)
          ORDER BY choice.display_order) AS localized
      FROM battle_v3.round_choices AS choice
      CROSS JOIN LATERAL (SELECT jsonb_build_object('id', choice.choice_token, 'sort_order', choice.display_order,
        'source_sort_order', choice.media_order, 'image_url', choice.image_url, 'is_correct', choice.is_correct)) AS payload(media)
      WHERE (choice.match_id, choice.round_number) = (round.match_id, round.round_number)
    ) AS choices
    LEFT JOIN battle_v3.round_answers AS player_answer
      ON (player_answer.match_id, player_answer.round_number, player_answer.user_id) = (round.match_id, round.round_number, viewer)
    LEFT JOIN battle_v3.round_answers AS opponent_answer
      ON (opponent_answer.match_id, opponent_answer.round_number, opponent_answer.user_id) = (round.match_id, round.round_number, opponent)
    WHERE round.match_id = room.id AND round.locked_at IS NOT NULL
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION battle_v3.capture_ranked_wallet_before(), battle_v3.capture_ranked_wallet_after(),
  battle_v3.battle_player_presentation(uuid, integer, integer), battle_v3.online_battle_summary(public.battle_rooms, uuid),
  battle_v3.online_battle_view(public.battle_rooms, uuid, text, timestamptz),
  public.get_battle_player_stats(), public.get_online_battle_review(uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_battle_player_stats(), public.get_online_battle_review(uuid, text) TO authenticated;

COMMIT;
