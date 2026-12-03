BEGIN;

-- These optional authoring tables use canonical IDs so translations share grading.
CREATE TABLE battle_v3.question_localizations (
  question_id uuid REFERENCES public.questions(id) ON DELETE CASCADE,
  language text CHECK (language IN ('en', 'ja', 'vi')),
  question_text text NOT NULL CHECK (btrim(question_text) <> ''),
  PRIMARY KEY (question_id, language)
);

CREATE TABLE battle_v3.choice_localizations (
  choice_id uuid REFERENCES public.answer_choices(id) ON DELETE CASCADE,
  language text CHECK (language IN ('en', 'ja', 'vi')),
  choice_text text NOT NULL CHECK (btrim(choice_text) <> ''),
  PRIMARY KEY (choice_id, language)
);

CREATE TABLE battle_v3.round_matches (
  match_id uuid PRIMARY KEY REFERENCES public.battle_rooms(id) ON DELETE CASCADE,
  question_count integer NOT NULL CHECK (question_count BETWEEN 1 AND 20),
  round_seconds integer NOT NULL CHECK (round_seconds BETWEEN 15 AND 60),
  current_round integer NOT NULL DEFAULT 1 CHECK (current_round BETWEEN 1 AND question_count)
);

CREATE TABLE battle_v3.rounds (
  match_id uuid REFERENCES battle_v3.round_matches(match_id) ON DELETE CASCADE,
  round_number integer CHECK (round_number BETWEEN 1 AND 20),
  question_token uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  canonical_question_id uuid NOT NULL,
  question_text text NOT NULL,
  question_localizations jsonb NOT NULL,
  image_url text,
  explanations jsonb NOT NULL,
  starts_at timestamptz,
  deadline_at timestamptz,
  locked_at timestamptz,
  advance_at timestamptz,
  PRIMARY KEY (match_id, round_number),
  UNIQUE (match_id, canonical_question_id),
  CHECK ((starts_at IS NULL AND deadline_at IS NULL) OR (starts_at IS NOT NULL AND deadline_at IS NOT NULL AND deadline_at > starts_at)),
  CHECK ((locked_at IS NULL AND advance_at IS NULL) OR (locked_at IS NOT NULL AND advance_at IS NOT NULL AND advance_at > locked_at))
);

CREATE TABLE battle_v3.round_choices (
  match_id uuid,
  round_number integer,
  choice_token uuid DEFAULT gen_random_uuid(),
  choice_text text NOT NULL,
  choice_localizations jsonb NOT NULL,
  display_order integer NOT NULL,
  media_order integer NOT NULL,
  image_url text,
  is_correct boolean NOT NULL,
  PRIMARY KEY (match_id, round_number, choice_token),
  UNIQUE (match_id, round_number, display_order),
  FOREIGN KEY (match_id, round_number) REFERENCES battle_v3.rounds ON DELETE CASCADE
);

CREATE TABLE battle_v3.round_answers (
  match_id uuid,
  round_number integer,
  user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,
  choice_token uuid NOT NULL,
  submitted_at timestamptz NOT NULL,
  is_correct boolean,
  PRIMARY KEY (match_id, round_number, user_id),
  FOREIGN KEY (match_id, round_number, choice_token) REFERENCES battle_v3.round_choices ON DELETE CASCADE
);

-- Publication carries only an invalidation hint. Protected state is read through the RPC.
CREATE TABLE public.battle_round_signals (
  match_id uuid PRIMARY KEY REFERENCES battle_v3.round_matches(match_id) ON DELETE CASCADE,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0)
);

ALTER TABLE battle_v3.question_localizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE battle_v3.choice_localizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE battle_v3.round_matches ENABLE ROW LEVEL SECURITY;
ALTER TABLE battle_v3.rounds ENABLE ROW LEVEL SECURITY;
ALTER TABLE battle_v3.round_choices ENABLE ROW LEVEL SECURITY;
ALTER TABLE battle_v3.round_answers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.battle_round_signals ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON battle_v3.question_localizations, battle_v3.choice_localizations, battle_v3.round_matches,
  battle_v3.rounds, battle_v3.round_choices, battle_v3.round_answers, public.battle_round_signals
  FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.battle_round_signals TO authenticated;

CREATE INDEX battle_round_answers_user_idx ON battle_v3.round_answers (user_id);

CREATE FUNCTION public.can_view_battle_round_signal(target_match_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.battle_rooms WHERE id = target_match_id
    AND v3_mode IS NOT NULL AND auth.uid() IN (creator_id, opponent_id));
$$;

CREATE POLICY participant_battle_round_signals ON public.battle_round_signals FOR SELECT TO authenticated
  USING (public.can_view_battle_round_signal(match_id));

DO $publication$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_publication WHERE pubname = 'supabase_realtime') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.battle_round_signals;
  END IF;
END;
$publication$;

CREATE FUNCTION battle_v3.prepare_online_battle(target_match uuid, mode battle_v3.online_mode, first_start timestamptz)
RETURNS void LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  selected_questions uuid[];
  duration_seconds integer;
  inserted_questions integer;
BEGIN
  IF mode = 'ranked' THEN
    SELECT question_ids, seconds_per_question INTO selected_questions, duration_seconds
    FROM battle_v3.ranked_match_rules WHERE match_id = target_match;
  ELSE
    SELECT question_ids, seconds_per_question INTO selected_questions, duration_seconds
    FROM battle_v3.private_room_rules WHERE room_id = target_match;
  END IF;
  IF selected_questions IS NULL THEN RETURN; END IF;

  INSERT INTO battle_v3.round_matches (match_id, question_count, round_seconds)
  VALUES (target_match, cardinality(selected_questions), duration_seconds)
  ON CONFLICT (match_id) DO NOTHING;
  IF NOT FOUND THEN RETURN; END IF;

  INSERT INTO battle_v3.rounds (
    match_id, round_number, canonical_question_id, question_text, question_localizations, image_url,
    explanations, starts_at, deadline_at
  )
  SELECT target_match, selected.ordinality, question.id, question.question_text,
    coalesce((SELECT jsonb_object_agg(language, localization.question_text)
      FROM battle_v3.question_localizations AS localization WHERE localization.question_id = question.id), '{}'::jsonb),
    question.image_url,
    jsonb_strip_nulls(jsonb_build_object('default', nullif(btrim(question.explanation), ''),
      'en', nullif(btrim(question.explanation_en), ''), 'ja', nullif(btrim(question.explanation_ja), ''),
      'vi', nullif(btrim(question.explanation_vi), ''))),
    CASE WHEN selected.ordinality = 1 THEN first_start END,
    CASE WHEN selected.ordinality = 1 THEN first_start + make_interval(secs => duration_seconds) END
  FROM unnest(selected_questions) WITH ORDINALITY AS selected(question_id, ordinality)
  JOIN public.questions AS question ON question.id = selected.question_id;

  GET DIAGNOSTICS inserted_questions = ROW_COUNT;
  IF inserted_questions <> cardinality(selected_questions) THEN
    RAISE EXCEPTION 'A selected battle question is unavailable' USING ERRCODE = '55000';
  END IF;

  INSERT INTO battle_v3.round_choices (match_id, round_number, choice_text, choice_localizations,
    display_order, media_order, image_url, is_correct)
  SELECT target_match, round.round_number, choice.choice_text,
    coalesce((SELECT jsonb_object_agg(language, localization.choice_text)
      FROM battle_v3.choice_localizations AS localization WHERE localization.choice_id = choice.id), '{}'::jsonb),
    row_number() OVER (PARTITION BY round.round_number ORDER BY random()) - 1,
    choice.sort_order, choice.image_url, choice.is_correct
  FROM battle_v3.rounds AS round
  JOIN public.answer_choices AS choice ON choice.question_id = round.canonical_question_id
  WHERE round.match_id = target_match;

  IF EXISTS (
    SELECT 1 FROM battle_v3.rounds AS round WHERE round.match_id = target_match
      AND (NOT EXISTS (SELECT 1 FROM battle_v3.round_choices WHERE match_id = target_match
        AND round_number = round.round_number AND is_correct)
      OR NOT EXISTS (SELECT 1 FROM battle_v3.round_choices WHERE match_id = target_match
        AND round_number = round.round_number AND NOT is_correct))
  ) THEN RAISE EXCEPTION 'A battle question has no playable choices' USING ERRCODE = '55000'; END IF;

  INSERT INTO public.battle_round_signals (match_id) VALUES (target_match);
END;
$$;

CREATE FUNCTION battle_v3.prepare_countdown_rounds()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM battle_v3.prepare_online_battle(NEW.id, NEW.v3_mode, coalesce(NEW.started_at, clock_timestamp() + interval '3 seconds'));
  RETURN NEW;
END;
$$;

CREATE TRIGGER prepare_countdown_rounds
  AFTER UPDATE OF v3_state ON public.battle_rooms FOR EACH ROW
  WHEN (NEW.v3_mode IS NOT NULL AND OLD.v3_state = 'ready' AND NEW.v3_state = 'countdown')
  EXECUTE FUNCTION battle_v3.prepare_countdown_rounds();

CREATE FUNCTION battle_v3.advance_online_battle(room public.battle_rooms, checked_at timestamptz)
RETURNS public.battle_rooms LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  match_rules battle_v3.round_matches;
  live_round battle_v3.rounds;
  reveal_at timestamptz;
  next_number integer;
  creator_gain integer;
  opponent_gain integer;
  changed boolean := false;
BEGIN
  SELECT * INTO STRICT match_rules FROM battle_v3.round_matches WHERE match_id = room.id;

  LOOP
    EXIT WHEN room.v3_state NOT IN ('countdown', 'active', 'round_results');
    SELECT * INTO STRICT live_round FROM battle_v3.rounds
    WHERE match_id = room.id AND round_number = match_rules.current_round;

    EXIT WHEN checked_at < live_round.starts_at;
    IF room.v3_state = 'countdown' THEN
      UPDATE public.battle_rooms SET v3_state = 'active' WHERE id = room.id RETURNING * INTO room;
      changed := true;
    END IF;

    IF room.v3_state = 'active' THEN
      EXIT WHEN checked_at < live_round.deadline_at AND
        (SELECT count(*) FROM battle_v3.round_answers WHERE match_id = room.id AND round_number = live_round.round_number) < 2;
      reveal_at := least(checked_at, live_round.deadline_at);
      UPDATE battle_v3.round_answers AS answer SET is_correct = choice.is_correct
      FROM battle_v3.round_choices AS choice
      WHERE answer.match_id = room.id AND answer.round_number = live_round.round_number
        AND (choice.match_id, choice.round_number, choice.choice_token) =
          (answer.match_id, answer.round_number, answer.choice_token);

      SELECT count(*) FILTER (WHERE user_id = room.creator_id AND is_correct),
             count(*) FILTER (WHERE user_id = room.opponent_id AND is_correct)
      INTO creator_gain, opponent_gain
      FROM battle_v3.round_answers WHERE match_id = room.id AND round_number = live_round.round_number;

      UPDATE battle_v3.rounds SET locked_at = reveal_at, advance_at = reveal_at + interval '2 seconds'
      WHERE match_id = room.id AND round_number = live_round.round_number RETURNING * INTO live_round;
      UPDATE public.battle_rooms SET v3_state = 'round_results',
        creator_score = creator_score + creator_gain, opponent_score = opponent_score + opponent_gain
      WHERE id = room.id RETURNING * INTO room;
      changed := true;
    END IF;

    EXIT WHEN checked_at < live_round.advance_at;
    IF live_round.round_number = match_rules.question_count THEN
      UPDATE public.battle_rooms SET v3_state = 'completed', winner_id = CASE
        WHEN creator_score > opponent_score THEN creator_id
        WHEN opponent_score > creator_score THEN opponent_id
      END WHERE id = room.id RETURNING * INTO room;
      changed := true;
      EXIT;
    END IF;

    next_number := live_round.round_number + 1;
    UPDATE battle_v3.rounds SET starts_at = live_round.advance_at,
      deadline_at = live_round.advance_at + make_interval(secs => match_rules.round_seconds)
    WHERE match_id = room.id AND round_number = next_number;
    UPDATE battle_v3.round_matches SET current_round = next_number
    WHERE match_id = room.id RETURNING * INTO match_rules;
    UPDATE public.battle_rooms SET v3_state = 'active' WHERE id = room.id RETURNING * INTO room;
    changed := true;
  END LOOP;

  IF changed THEN
    UPDATE public.battle_round_signals SET revision = revision + 1 WHERE match_id = room.id;
  END IF;
  RETURN room;
END;
$$;



CREATE FUNCTION battle_v3.online_battle_view(room public.battle_rooms, viewer uuid, requested_language text, checked_at timestamptz)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path = '' AS $$
DECLARE
  match_rules battle_v3.round_matches;
  live_round battle_v3.rounds;
  my_side boolean := viewer = room.creator_id;
  other_player uuid := CASE WHEN viewer = room.creator_id THEN room.opponent_id ELSE room.creator_id END;
  player_name text;
  opponent_name text;
  phase text := room.v3_state::text;
  phase_ends_at timestamptz;
  active_question jsonb;
  round_outcome jsonb;
  your_submission uuid;
  opponent_submission uuid;
  translated boolean;
  rank_change integer;
  coin_change integer;
BEGIN
  SELECT * INTO STRICT match_rules FROM battle_v3.round_matches WHERE match_id = room.id;
  SELECT name INTO player_name FROM public.profiles WHERE id = viewer;
  SELECT name INTO opponent_name FROM public.profiles WHERE id = other_player;

  IF phase IN ('countdown', 'active', 'round_results') THEN
    SELECT * INTO STRICT live_round FROM battle_v3.rounds
    WHERE match_id = room.id AND round_number = match_rules.current_round;

    IF checked_at < live_round.starts_at OR phase = 'countdown' THEN
      phase := 'countdown';
      phase_ends_at := live_round.starts_at;
    ELSE
      phase_ends_at := CASE WHEN phase = 'active' THEN live_round.deadline_at ELSE live_round.advance_at END;
      SELECT choice_token INTO your_submission FROM battle_v3.round_answers
      WHERE match_id = room.id AND round_number = live_round.round_number AND user_id = viewer;
      SELECT choice_token INTO opponent_submission FROM battle_v3.round_answers
      WHERE match_id = room.id AND round_number = live_round.round_number AND user_id = other_player;

      translated := live_round.question_localizations ? requested_language AND NOT EXISTS (
        SELECT 1 FROM battle_v3.round_choices WHERE match_id = room.id AND round_number = live_round.round_number
          AND NOT (choice_localizations ? requested_language)
      );

      active_question := jsonb_build_object('id', live_round.question_token,
        'question_text', CASE WHEN translated THEN live_round.question_localizations->>requested_language ELSE live_round.question_text END,
        'image_url', live_round.image_url, 'media_prompt', CASE WHEN translated THEN live_round.question_text END,
        'question_number', live_round.round_number,
        'choices', (SELECT jsonb_agg(jsonb_build_object('id', choice_token,
          'choice_text', CASE WHEN translated THEN choice_localizations->>requested_language ELSE choice_text END,
          'sort_order', display_order, 'source_sort_order', media_order, 'image_url', image_url) ORDER BY display_order)
          FROM battle_v3.round_choices WHERE match_id = room.id AND round_number = live_round.round_number)
      );

      IF phase = 'round_results' THEN
        round_outcome := jsonb_build_object(
          'opponent_choice_id', opponent_submission,
          'correct_choice_ids', (SELECT jsonb_agg(choice_token ORDER BY display_order)
            FROM battle_v3.round_choices WHERE match_id = room.id AND round_number = live_round.round_number AND is_correct),
          'explanation', coalesce(live_round.explanations->>requested_language,
            live_round.explanations->>'ja', live_round.explanations->>'default')
        );
      END IF;
    END IF;
  ELSIF room.v3_mode = 'ranked' THEN
    SELECT rating_delta INTO rank_change FROM battle_v3.rating_history WHERE match_id = room.id AND user_id = viewer;
    SELECT net_change INTO coin_change FROM battle_v3.battle_escrow WHERE match_id = room.id AND user_id = viewer;
  END IF;

  RETURN jsonb_build_object(
    'match_id', room.id, 'mode', room.v3_mode, 'state', phase, 'server_time', checked_at,
    'revision', (SELECT revision FROM public.battle_round_signals WHERE match_id = room.id),
    'round_number', match_rules.current_round, 'question_count', match_rules.question_count,
    'round_seconds', match_rules.round_seconds, 'starts_at', live_round.starts_at, 'phase_ends_at', phase_ends_at,
    'question', active_question, 'your_choice_id', your_submission, 'opponent_submitted', opponent_submission IS NOT NULL,
    'round_result', round_outcome,
    'player_name', player_name, 'opponent_name', opponent_name,
    'player_score', CASE WHEN my_side THEN room.creator_score ELSE room.opponent_score END,
    'opponent_score', CASE WHEN my_side THEN room.opponent_score ELSE room.creator_score END,
    'outcome', CASE WHEN phase IN ('completed', 'forfeited') THEN
      CASE WHEN room.winner_id = viewer THEN 'win' WHEN room.winner_id IS NULL THEN 'draw' ELSE 'loss' END
    END, 'net_rp', rank_change, 'net_mc', coin_change
  );
END;
$$;

CREATE FUNCTION battle_v3.lock_online_battle(target_match_id uuid, viewer uuid)
RETURNS public.battle_rooms LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  room public.battle_rooms;
BEGIN
  SELECT battle.* INTO room
  FROM public.battle_rooms AS battle JOIN battle_v3.round_matches AS match ON match.match_id = battle.id
  WHERE battle.id = target_match_id AND viewer IN (battle.creator_id, battle.opponent_id)
  FOR UPDATE OF battle;

  IF NOT FOUND THEN RAISE EXCEPTION 'Online battle unavailable' USING ERRCODE = '42501'; END IF;
  RETURN room;
END;
$$;

CREATE FUNCTION public.get_online_battle_round(target_match_id uuid, display_language text DEFAULT 'ja')
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  player uuid := auth.uid();
  room public.battle_rooms;
  checked_at timestamptz;
BEGIN
  room := battle_v3.lock_online_battle(target_match_id, player);
  checked_at := clock_timestamp();
  room := battle_v3.advance_online_battle(room, checked_at);
  RETURN battle_v3.online_battle_view(room, player, display_language, checked_at);
END;
$$;

CREATE FUNCTION public.submit_online_battle_round_answer(
  target_match_id uuid, target_question uuid, selected_choice uuid, display_language text DEFAULT 'ja'
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  player uuid := auth.uid();
  room public.battle_rooms;
  candidate_round battle_v3.rounds;
  saved_answer battle_v3.round_answers;
  checked_at timestamptz;
  reply_error text;
BEGIN
  room := battle_v3.lock_online_battle(target_match_id, player);
  checked_at := clock_timestamp();
  room := battle_v3.advance_online_battle(room, checked_at);

  SELECT * INTO candidate_round FROM battle_v3.rounds
  WHERE match_id = target_match_id AND question_token = target_question;
  IF FOUND THEN
    SELECT * INTO saved_answer FROM battle_v3.round_answers
    WHERE match_id = room.id AND round_number = candidate_round.round_number AND user_id = player;
  END IF;

  IF saved_answer.choice_token IS NOT NULL THEN
    IF saved_answer.choice_token IS DISTINCT FROM selected_choice THEN reply_error := 'alreadyAnswered'; END IF;
  ELSIF candidate_round.deadline_at IS NOT NULL AND checked_at >= candidate_round.deadline_at THEN
    reply_error := 'deadlinePassed';
  ELSIF room.v3_state <> 'active' OR candidate_round.starts_at > checked_at THEN
    reply_error := 'roundClosed';
  ELSIF candidate_round.round_number IS DISTINCT FROM (
    SELECT current_round FROM battle_v3.round_matches WHERE match_id = room.id
  ) THEN
    reply_error := 'questionUnavailable';
  ELSIF NOT EXISTS (
    SELECT 1 FROM battle_v3.round_choices WHERE match_id = room.id
      AND round_number = candidate_round.round_number AND choice_token = selected_choice
  ) THEN
    reply_error := 'choiceUnavailable';
  ELSE
    checked_at := clock_timestamp();
    IF checked_at < candidate_round.deadline_at THEN
      INSERT INTO battle_v3.round_answers (match_id, round_number, user_id, choice_token, submitted_at)
      VALUES (room.id, candidate_round.round_number, player, selected_choice, checked_at)
      RETURNING * INTO saved_answer;
      UPDATE public.battle_round_signals SET revision = revision + 1 WHERE match_id = room.id;
    ELSE
      reply_error := 'deadlinePassed';
    END IF;
    room := battle_v3.advance_online_battle(room, checked_at);
  END IF;

  RETURN jsonb_build_object('error', reply_error,
    'receipt', CASE WHEN reply_error IS NULL THEN jsonb_build_object('question_id', target_question,
      'choice_id', saved_answer.choice_token, 'submitted_at', saved_answer.submitted_at) END,
    'battle', battle_v3.online_battle_view(room, player, display_language, checked_at));
END;
$$;

-- The same signed-in player cannot read the currently protected question through study.
-- Opaque round tokens are unrelated to the catalog IDs and remain usable after grading.
CREATE FUNCTION public.can_read_study_question(target_question uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT NOT EXISTS (
    SELECT 1 FROM battle_v3.ranked_match_slots AS slot
    JOIN public.battle_rooms AS room ON room.id = slot.match_id
    JOIN battle_v3.round_matches AS match ON match.match_id = slot.match_id
    JOIN battle_v3.rounds AS round ON (round.match_id, round.round_number) = (match.match_id, match.current_round)
    WHERE slot.user_id = auth.uid() AND round.canonical_question_id = target_question
      AND room.v3_state IN ('countdown', 'active') AND round.deadline_at > statement_timestamp()
  );
$$;

DROP POLICY IF EXISTS anon_select_questions ON public.questions;
DROP POLICY IF EXISTS anon_select_choices ON public.answer_choices;

CREATE POLICY protect_live_ranked_question ON public.questions AS RESTRICTIVE FOR SELECT TO authenticated
  USING (public.can_read_study_question(id));
CREATE POLICY protect_live_ranked_choices ON public.answer_choices AS RESTRICTIVE FOR SELECT TO authenticated
  USING (public.can_read_study_question(question_id));

CREATE FUNCTION battle_v3.reject_live_ranked_study_answer()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT public.can_read_study_question(NEW.question_id) THEN
    RAISE EXCEPTION 'This study question is temporarily unavailable during your ranked round' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER guard_live_ranked_practice_answer BEFORE INSERT ON public.session_answers
  FOR EACH ROW EXECUTE FUNCTION battle_v3.reject_live_ranked_study_answer();
CREATE TRIGGER guard_live_ranked_exam_answer BEFORE INSERT ON public.exam_answers
  FOR EACH ROW EXECUTE FUNCTION battle_v3.reject_live_ranked_study_answer();

REVOKE EXECUTE ON FUNCTION battle_v3.prepare_online_battle(uuid, battle_v3.online_mode, timestamptz),
  battle_v3.prepare_countdown_rounds(), battle_v3.advance_online_battle(public.battle_rooms, timestamptz),
  battle_v3.online_battle_view(public.battle_rooms, uuid, text, timestamptz), battle_v3.lock_online_battle(uuid, uuid),
  battle_v3.reject_live_ranked_study_answer(), public.can_view_battle_round_signal(uuid), public.can_read_study_question(uuid),
  public.get_online_battle_round(uuid, text), public.submit_online_battle_round_answer(uuid, uuid, uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.can_view_battle_round_signal(uuid), public.can_read_study_question(uuid),
  public.get_online_battle_round(uuid, text), public.submit_online_battle_round_answer(uuid, uuid, uuid, text) TO authenticated;


CREATE OR REPLACE FUNCTION battle_v3.resolve_ranked_queue_offer()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  offer battle_v3.ranked_wager_offers;
BEGIN
  IF NEW.v3_state = 'ready' THEN
    DELETE FROM public.battle_matchmaking_queue WHERE ranked_offer_id = NEW.id;

    -- Only matchmaking-issued offers have server-owned ranked rules.
    IF EXISTS (SELECT 1 FROM battle_v3.ranked_match_rules WHERE match_id = NEW.id) THEN
      UPDATE public.battle_rooms SET v3_state = 'countdown', started_at = clock_timestamp() + interval '3 seconds' WHERE id = NEW.id;
    END IF;
  ELSE
    SELECT * INTO STRICT offer FROM battle_v3.ranked_wager_offers WHERE match_id = NEW.id;
    IF EXISTS (SELECT 1 FROM battle_v3.settings WHERE singleton AND enabled) THEN
      UPDATE public.battle_matchmaking_queue AS entry
      SET ranked_status = 'searching', ranked_offer_id = NULL, ranked_rating = rating.rating
      FROM battle_v3.player_ratings AS rating
      WHERE entry.ranked_offer_id = NEW.id AND rating.user_id = entry.user_id
        AND (offer.cancellation_reason = 'offer_changed'
          OR (entry.user_id = NEW.creator_id AND offer.creator_accepted_at IS NOT NULL)
          OR (entry.user_id = NEW.opponent_id AND offer.opponent_accepted_at IS NOT NULL));
    END IF;
    DELETE FROM public.battle_matchmaking_queue WHERE ranked_offer_id = NEW.id;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.start_private_room(target_room_id uuid, expected_version uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  room public.battle_rooms;
  rules battle_v3.private_room_rules;
BEGIN
  PERFORM battle_v3.lock_matchmaking();
  room := battle_v3.private_room_for_viewer(target_room_id, true);
  IF room.v3_state IN ('countdown', 'active', 'round_results') THEN RETURN battle_v3.private_room_view(room.id, auth.uid()); END IF;
  IF room.v3_state NOT IN ('private_room_waiting', 'ready') THEN RAISE EXCEPTION 'privateRoom.closed' USING ERRCODE = '55000'; END IF;
  IF NOT EXISTS (SELECT 1 FROM battle_v3.settings WHERE singleton AND enabled) THEN
    RAISE EXCEPTION 'privateRoom.unavailable' USING ERRCODE = '55000';
  END IF;
  SELECT * INTO STRICT rules FROM battle_v3.private_room_rules WHERE room_id = room.id;
  IF rules.version IS DISTINCT FROM expected_version THEN RAISE EXCEPTION 'privateRoom.settingsChanged' USING ERRCODE = '55000'; END IF;
  IF room.opponent_id IS NULL OR NOT rules.host_ready OR NOT rules.guest_ready THEN
    RAISE EXCEPTION 'privateRoom.readyRequired' USING ERRCODE = '55000';
  END IF;

  IF (SELECT count(*) FROM public.questions AS question WHERE question.id = ANY(rules.question_ids)
    AND (rules.subject_id IS NULL OR question.subject_id = rules.subject_id)
    AND EXISTS (SELECT 1 FROM public.answer_choices WHERE question_id = question.id AND is_correct)
    AND EXISTS (SELECT 1 FROM public.answer_choices WHERE question_id = question.id AND NOT is_correct)
  ) <> rules.question_count THEN
    PERFORM battle_v3.assign_private_room_rules(room.id, rules.question_count, rules.seconds_per_question, rules.subject_id,
      rules.previous_questions);
    UPDATE battle_v3.private_room_rules SET host_ready = true, guest_ready = true WHERE room_id = room.id;
  END IF;

  UPDATE public.battle_rooms SET v3_state = 'countdown', started_at = clock_timestamp() + interval '3 seconds' WHERE id = room.id;
  RETURN battle_v3.private_room_view(room.id, auth.uid());
END;
$$;

CREATE OR REPLACE FUNCTION public.start_study_mock_exam()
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
    WHERE public.can_read_study_question(question.id)
      AND EXISTS (SELECT 1 FROM public.answer_choices AS choice WHERE choice.question_id = question.id AND choice.is_correct)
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

-- Earlier phases created active placeholders before there was a round engine.
-- Start the first real round for those matches and refund an invalid ranked snapshot.
DO $upgrade$
DECLARE
  room public.battle_rooms;
  first_start timestamptz;
BEGIN
  FOR room IN SELECT battle.* FROM public.battle_rooms AS battle
    WHERE battle.v3_mode IS NOT NULL AND battle.v3_state IN ('countdown', 'active')
      AND (EXISTS (SELECT 1 FROM battle_v3.ranked_match_rules WHERE match_id = battle.id)
        OR EXISTS (SELECT 1 FROM battle_v3.private_room_rules WHERE room_id = battle.id))
  LOOP
    first_start := clock_timestamp() + interval '3 seconds';
    BEGIN
      PERFORM battle_v3.prepare_online_battle(room.id, room.v3_mode, first_start);
      UPDATE public.battle_rooms SET started_at = first_start WHERE id = room.id;
    EXCEPTION WHEN SQLSTATE '55000' OR unique_violation THEN
      UPDATE public.battle_rooms SET v3_state = 'cancelled' WHERE id = room.id;
    END;
  END LOOP;
END;
$upgrade$;

COMMIT;
