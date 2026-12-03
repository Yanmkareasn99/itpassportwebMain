BEGIN;

ALTER TABLE battle_v3.ranked_wager_offers ADD COLUMN settled_at timestamptz;

CREATE FUNCTION battle_v3.guard_ranked_settlement()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  rules battle_v3.round_matches;
  locked_rounds integer;
  scores record;
BEGIN
  IF EXISTS (SELECT 1 FROM battle_v3.ranked_wager_offers WHERE match_id = OLD.id AND settled_at IS NOT NULL) THEN
    RAISE EXCEPTION 'Ranked match already settled' USING ERRCODE = '55000';
  END IF;
  IF NEW.v3_state NOT IN ('completed', 'forfeited') THEN RETURN NEW; END IF;

  SELECT * INTO rules FROM battle_v3.round_matches WHERE match_id = OLD.id;
  IF FOUND THEN
    IF NEW.v3_state = 'completed' THEN
      SELECT count(*) INTO locked_rounds
      FROM battle_v3.rounds WHERE match_id = OLD.id AND locked_at IS NOT NULL;
      SELECT count(*) FILTER (WHERE answer.user_id = OLD.creator_id AND choice.is_correct) AS creator_score,
        count(*) FILTER (WHERE answer.user_id = OLD.opponent_id AND choice.is_correct) AS opponent_score,
        count(*) FILTER (WHERE answer.user_id NOT IN (OLD.creator_id, OLD.opponent_id)
          OR answer.is_correct IS DISTINCT FROM choice.is_correct
          OR answer.submitted_at < round.starts_at OR answer.submitted_at >= round.deadline_at) AS invalid_answers
      INTO scores
      FROM battle_v3.round_answers AS answer
      JOIN battle_v3.round_choices AS choice USING (match_id, round_number, choice_token)
      JOIN battle_v3.rounds AS round USING (match_id, round_number)
      WHERE answer.match_id = OLD.id;
      IF rules.current_round <> rules.question_count OR locked_rounds <> rules.question_count
        OR scores.invalid_answers <> 0 OR NEW.creator_score IS DISTINCT FROM scores.creator_score
        OR NEW.opponent_score IS DISTINCT FROM scores.opponent_score THEN
        RAISE EXCEPTION 'Ranked result must match the locked server rounds' USING ERRCODE = '23514';
      END IF;
    ELSIF rules.termination_reason IS NULL OR rules.termination_reason NOT IN ('surrender', 'disconnect_forfeit')
      OR (rules.termination_actor IN (OLD.creator_id, OLD.opponent_id)) IS NOT TRUE
      OR NEW.winner_id IS DISTINCT FROM (CASE WHEN rules.termination_actor = OLD.creator_id THEN OLD.opponent_id ELSE OLD.creator_id END) THEN
      RAISE EXCEPTION 'Ranked forfeit requires an adjudicated participant' USING ERRCODE = '23514';
    END IF;
  END IF;

  -- The caller already holds the match lock. Take both pairs of locks before either side is changed.
  PERFORM battle_v3.lock_ranked_ratings(OLD.creator_id, OLD.opponent_id);
  PERFORM battle_v3.lock_coin_wallets(OLD.creator_id, OLD.opponent_id);
  RETURN NEW;
END;
$$;

CREATE TRIGGER validate_ranked_settlement
  BEFORE UPDATE OF v3_state ON public.battle_rooms FOR EACH ROW
  WHEN (OLD.v3_mode = 'ranked' AND NEW.v3_state IN ('completed', 'forfeited', 'cancelled', 'expired'))
  EXECUTE FUNCTION battle_v3.guard_ranked_settlement();

CREATE FUNCTION battle_v3.ranked_settlement_recorded(room public.battle_rooms)
RETURNS boolean LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT room.v3_mode = 'ranked' AND room.v3_state IN ('completed', 'forfeited', 'cancelled', 'expired')
    AND room.completed_at IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM battle_v3.ranked_match_slots WHERE match_id = room.id)
    AND NOT EXISTS (SELECT 1 FROM battle_v3.battle_escrow WHERE match_id = room.id AND released_at IS NULL)
    AND CASE WHEN room.v3_state IN ('completed', 'forfeited') THEN
      (SELECT count(*) FROM battle_v3.rating_history WHERE match_id = room.id) = 2
      AND (SELECT count(*) FROM battle_v3.battle_escrow WHERE match_id = room.id) = 2
    ELSE NOT EXISTS (SELECT 1 FROM battle_v3.rating_history WHERE match_id = room.id) END;
$$;

UPDATE battle_v3.ranked_wager_offers AS offer SET settled_at = room.completed_at
FROM public.battle_rooms AS room
WHERE offer.match_id = room.id AND battle_v3.ranked_settlement_recorded(room);

CREATE FUNCTION battle_v3.mark_ranked_settlement()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF battle_v3.ranked_settlement_recorded(NEW) IS NOT TRUE THEN
    RAISE EXCEPTION 'Ranked settlement is incomplete' USING ERRCODE = '55000';
  END IF;
  UPDATE battle_v3.ranked_wager_offers SET settled_at = NEW.completed_at
  WHERE match_id = NEW.id AND settled_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Ranked settlement marker is unavailable' USING ERRCODE = '55000'; END IF;
  RETURN NEW;
END;
$$;

-- PostgreSQL fires same-kind triggers in name order. Mark only after the rating and escrow triggers.
CREATE TRIGGER zz_mark_ranked_settlement
  AFTER UPDATE OF v3_state ON public.battle_rooms FOR EACH ROW
  WHEN (NEW.v3_mode = 'ranked' AND NEW.v3_state IN ('completed', 'forfeited', 'cancelled', 'expired'))
  EXECUTE FUNCTION battle_v3.mark_ranked_settlement();

ALTER FUNCTION battle_v3.recover_terminal_ranked_escrow(public.battle_rooms) RENAME TO repair_terminal_ranked_escrow;
CREATE FUNCTION battle_v3.recover_terminal_ranked_escrow(room public.battle_rooms)
RETURNS integer LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  repaired integer := battle_v3.repair_terminal_ranked_escrow(room);
BEGIN
  IF repaired > 0 AND battle_v3.ranked_settlement_recorded(room) THEN
    UPDATE battle_v3.ranked_wager_offers SET settled_at = room.completed_at WHERE match_id = room.id AND settled_at IS NULL;
  END IF;
  RETURN repaired;
END;
$$;

CREATE FUNCTION battle_v3.reject_battle_snapshot_update()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  RAISE EXCEPTION 'Battle snapshot is immutable' USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER protect_ranked_rating_snapshot BEFORE UPDATE ON battle_v3.ranked_rating_snapshots
  FOR EACH ROW EXECUTE FUNCTION battle_v3.reject_battle_snapshot_update();
CREATE TRIGGER protect_ranked_match_rules BEFORE UPDATE ON battle_v3.ranked_match_rules
  FOR EACH ROW EXECUTE FUNCTION battle_v3.reject_battle_snapshot_update();
CREATE TRIGGER protect_ranked_history
  BEFORE UPDATE OF id, match_id, user_id, rating_before, rating_after, rating_delta, outcome, algorithm_version, created_at
  ON battle_v3.rating_history
  FOR EACH ROW EXECUTE FUNCTION battle_v3.reject_battle_snapshot_update();
-- The account-deletion foreign key may clear the opponent reference.
CREATE TRIGGER protect_ranked_history_opponent BEFORE UPDATE OF opponent_id ON battle_v3.rating_history
  FOR EACH ROW WHEN (NEW.opponent_id IS NOT NULL)
  EXECUTE FUNCTION battle_v3.reject_battle_snapshot_update();
CREATE TRIGGER protect_ranked_wager_snapshot
  BEFORE UPDATE OF match_id, base_wager, creator_placement, opponent_placement, original_creator_win, original_opponent_win,
    coins_if_creator_wins, coins_if_opponent_wins ON battle_v3.ranked_wager_offers
  FOR EACH ROW EXECUTE FUNCTION battle_v3.reject_battle_snapshot_update();
CREATE TRIGGER protect_round_match_rules
  BEFORE UPDATE OF match_id, question_count, round_seconds, presence_timeout_seconds, reconnect_grace_seconds ON battle_v3.round_matches
  FOR EACH ROW EXECUTE FUNCTION battle_v3.reject_battle_snapshot_update();
CREATE TRIGGER protect_round_questions
  BEFORE UPDATE OF match_id, round_number, question_token, canonical_question_id, question_text,
    question_localizations, image_url, explanations ON battle_v3.rounds
  FOR EACH ROW EXECUTE FUNCTION battle_v3.reject_battle_snapshot_update();
CREATE TRIGGER protect_round_choices BEFORE UPDATE ON battle_v3.round_choices
  FOR EACH ROW EXECUTE FUNCTION battle_v3.reject_battle_snapshot_update();

REVOKE EXECUTE ON FUNCTION battle_v3.guard_ranked_settlement(), battle_v3.ranked_settlement_recorded(public.battle_rooms),
  battle_v3.mark_ranked_settlement(), battle_v3.repair_terminal_ranked_escrow(public.battle_rooms),
  battle_v3.recover_terminal_ranked_escrow(public.battle_rooms), battle_v3.reject_battle_snapshot_update()
  FROM PUBLIC, anon, authenticated;

COMMIT;
