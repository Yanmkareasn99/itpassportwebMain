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

CREATE FUNCTION pg_temp.player(number integer)
RETURNS uuid LANGUAGE sql IMMUTABLE AS $$ SELECT md5('round-player-' || number)::uuid $$;

CREATE FUNCTION pg_temp.sign_in(number integer)
RETURNS void LANGUAGE sql AS $$ SELECT set_config('request.jwt.claim.sub', pg_temp.player(number)::text, true) $$;

CREATE FUNCTION pg_temp.next_round(match uuid, number integer)
RETURNS void LANGUAGE sql AS $$
  UPDATE battle_v3.rounds SET locked_at = clock_timestamp() - interval '2 seconds', advance_at = clock_timestamp() - interval '1 millisecond'
  WHERE match_id = match AND round_number = number;
$$;

INSERT INTO auth.users (id, email)
SELECT pg_temp.player(number), 'round-' || number || '@example.test' FROM generate_series(1, 7) AS number;

INSERT INTO public.questions (question_text, explanation_en, explanation_vi)
SELECT 'Canonical stem ' || number, 'Saved English explanation', 'Saved Vietnamese explanation'
FROM generate_series(1, 7) AS number;

INSERT INTO public.answer_choices (question_id, choice_text, is_correct, sort_order)
SELECT id, text, correct, source_order FROM public.questions CROSS JOIN (VALUES
  ('Canonical correct', true, 0), ('Canonical incorrect', false, 1)
) AS choices(text, correct, source_order);

INSERT INTO battle_v3.question_localizations
SELECT id, 'en', 'English stem' FROM public.questions UNION ALL
SELECT id, 'vi', 'Partial Vietnamese stem' FROM public.questions;
INSERT INTO battle_v3.choice_localizations
SELECT id, 'en', CASE WHEN is_correct THEN 'English correct' ELSE 'English incorrect' END FROM public.answer_choices UNION ALL
SELECT id, 'vi', 'Partial Vietnamese choice' FROM public.answer_choices WHERE is_correct;

UPDATE battle_v3.settings SET enabled = true;
INSERT INTO public.profile_points (user_id, balance)
SELECT pg_temp.player(number), 200 FROM generate_series(1, 7) AS number
ON CONFLICT (user_id) DO UPDATE SET balance = EXCLUDED.balance;

DO $$
DECLARE
  match uuid;
  current_token uuid;
  future_token uuid;
  correct uuid;
  wrong uuid;
  unrelated_choice uuid;
  catalog_id uuid;
  catalog_choice uuid;
  practice_id uuid;
  snapshot jsonb;
  answer jsonb;
  receipt jsonb;
  en jsonb;
  vi jsonb;
  idx integer;
  review jsonb;
BEGIN
  PERFORM pg_temp.sign_in(1);
  PERFORM public.find_ranked_match();
  PERFORM pg_temp.sign_in(2);
  match := (public.find_ranked_match()->'offer'->>'match_id')::uuid;
  PERFORM public.respond_to_ranked_offer(match, true);
  PERFORM pg_temp.sign_in(1);
  PERFORM pg_temp.assert_true(public.respond_to_ranked_offer(match, true)->>'state' = 'countdown', 'both acceptances schedule rather than start the first round');
  snapshot := public.get_online_battle_round(match, 'en');
  PERFORM pg_temp.assert_true(snapshot->>'state' = 'countdown' AND snapshot->>'question' IS NULL
    AND snapshot->>'phase_ends_at' = snapshot->>'starts_at'
    AND (snapshot->>'starts_at')::timestamptz BETWEEN clock_timestamp() AND clock_timestamp() + interval '3 seconds',
    'the countdown uses a single server start and exposes no question');

  SELECT question_token, canonical_question_id INTO current_token, catalog_id FROM battle_v3.rounds WHERE match_id = match AND round_number = 1;
  SELECT question_token INTO future_token FROM battle_v3.rounds WHERE match_id = match AND round_number = 2;
  SELECT choice_token INTO correct FROM battle_v3.round_choices WHERE match_id = match AND round_number = 1 AND is_correct;
  SELECT choice_token INTO wrong FROM battle_v3.round_choices WHERE match_id = match AND round_number = 1 AND NOT is_correct;
  SELECT choice_token INTO unrelated_choice FROM battle_v3.round_choices WHERE match_id = match AND round_number = 2 AND is_correct;
  SELECT id INTO catalog_choice FROM public.answer_choices WHERE question_id = catalog_id AND is_correct;
  INSERT INTO public.practice_sessions (user_id, total_questions, question_ids)
  VALUES (pg_temp.player(1), 1, ARRAY[catalog_id]) RETURNING id INTO practice_id;
  PERFORM pg_temp.assert_true(public.submit_online_battle_round_answer(match, current_token, correct)->>'error' = 'roundClosed',
    'answers during countdown are refused');

  UPDATE battle_v3.rounds SET starts_at = clock_timestamp() - interval '1 second', deadline_at = clock_timestamp() + interval '29 seconds'
  WHERE match_id = match AND round_number = 1;
  SET LOCAL ROLE authenticated;
  PERFORM pg_temp.assert_true(NOT EXISTS (SELECT 1 FROM public.questions WHERE id = catalog_id)
    AND NOT EXISTS (SELECT 1 FROM public.answer_choices WHERE question_id = catalog_id)
    AND EXISTS (SELECT 1 FROM public.questions WHERE id <> catalog_id), 'the live ranked question is hidden from this study catalog account');
  PERFORM pg_temp.expect_error(format('SELECT public.submit_study_practice_answer(%L,%L,%L)', practice_id,catalog_id,catalog_choice), '55000');
  PERFORM pg_temp.assert_true((SELECT count(*) = 1 FROM public.battle_round_signals WHERE match_id = match), 'a participant reads a minimal Realtime signal');
  PERFORM pg_temp.expect_error('SELECT * FROM battle_v3.round_choices', '42501');
  PERFORM pg_temp.expect_error(format('SELECT public.get_online_battle_review(%L)', match), '42501');

  en := public.get_online_battle_round(match, 'en');
  vi := public.get_online_battle_round(match, 'vi');
  PERFORM pg_temp.assert_true(en->>'state' = 'active' AND en->'question'->>'id' = current_token::text
    AND en->'question'->>'question_text' = 'English stem'
    AND vi->'question'->>'question_text' LIKE 'Canonical stem %'
    AND snapshot->>'starts_at' <> en->>'starts_at', 'complete translations are served and incomplete locale packs fall back together');
  PERFORM pg_temp.assert_true((SELECT array_agg(choice->>'id' ORDER BY index) FROM jsonb_array_elements(en->'question'->'choices') WITH ORDINALITY AS items(choice,index)) =
    (SELECT array_agg(choice->>'id' ORDER BY index) FROM jsonb_array_elements(vi->'question'->'choices') WITH ORDINALITY AS items(choice,index)),
    'both locales use identical tokens, shuffled order, and grading');
  PERFORM pg_temp.assert_true(en->>'round_result' IS NULL AND en::text NOT LIKE '%' || catalog_id::text || '%'
    AND en::text NOT LIKE '%' || future_token::text || '%' AND en::text NOT LIKE '%is_correct%'
    AND en::text NOT LIKE '%Saved English explanation%', 'current payload excludes canonical IDs, future tokens, grades, and explanations');

  PERFORM pg_temp.assert_true(public.submit_online_battle_round_answer(match,future_token,unrelated_choice)->>'error' = 'questionUnavailable',
    'a future round cannot accept an answer');
  PERFORM pg_temp.assert_true(public.submit_online_battle_round_answer(match,current_token,unrelated_choice)->>'error' = 'choiceUnavailable',
    'an unrelated choice is rejected');
  answer := public.submit_online_battle_round_answer(match,current_token,correct);
  receipt := answer->'receipt';
  PERFORM pg_temp.assert_true(answer->>'error' IS NULL AND answer->'battle'->>'your_choice_id' = correct::text
    AND answer->'battle'->>'round_result' IS NULL, 'first answer returns a receipt and reveals no grade');
  PERFORM pg_temp.assert_true(public.submit_online_battle_round_answer(match,current_token,correct)->'receipt' = receipt
    AND public.submit_online_battle_round_answer(match,current_token,wrong)->>'error' = 'alreadyAnswered', 'identical retries return the original receipt and conflicts are rejected');

  PERFORM pg_temp.sign_in(7);
  PERFORM pg_temp.expect_error(format('SELECT public.get_online_battle_round(%L)', match), '42501');
  PERFORM pg_temp.expect_error(format('SELECT public.submit_online_battle_round_answer(%L,%L,%L)', match,current_token,correct), '42501');
  PERFORM pg_temp.assert_true(NOT EXISTS (SELECT 1 FROM public.battle_round_signals WHERE match_id = match)
    AND EXISTS (SELECT 1 FROM public.questions WHERE id = catalog_id), 'third parties cannot read match signals and ordinary study remains available');

  PERFORM pg_temp.sign_in(2);
  snapshot := public.get_online_battle_round(match,'vi');
  PERFORM pg_temp.assert_true(snapshot->>'opponent_submitted' = 'true' AND snapshot->>'round_result' IS NULL
    AND snapshot->>'player_score' = '0' AND snapshot->>'opponent_score' = '0', 'the other player sees submission status only');
  answer := public.submit_online_battle_round_answer(match,current_token,correct,'vi');
  PERFORM pg_temp.assert_true(answer->'battle'->>'state' = 'round_results' AND answer->'battle'->>'player_score' = '1'
    AND answer->'battle'->>'opponent_score' = '1' AND answer->'battle'->'round_result'->>'opponent_choice_id' = correct::text
    AND answer->'battle'->'round_result'->>'explanation' = 'Saved Vietnamese explanation', 'both answers lock, score, and reveal the localized result');
  PERFORM pg_temp.assert_true(EXISTS (SELECT 1 FROM public.questions WHERE id = catalog_id), 'ordinary study access returns after the round locks');
  RESET ROLE;

  PERFORM pg_temp.next_round(match,1);
  snapshot := public.get_online_battle_round(match);
  PERFORM pg_temp.assert_true(snapshot->>'round_number' = '2' AND snapshot->'question'->>'id' = future_token::text
    AND (snapshot->>'phase_ends_at')::timestamptz - (snapshot->>'starts_at')::timestamptz = interval '30 seconds', 'round two uses the saved duration');
  PERFORM pg_temp.sign_in(1);
  PERFORM pg_temp.assert_true(public.submit_online_battle_round_answer(match,current_token,correct)->'receipt' = receipt, 'receipt remains identical after progression');

  UPDATE battle_v3.rounds SET starts_at = clock_timestamp() - interval '31 seconds', deadline_at = clock_timestamp() - interval '1 millisecond'
  WHERE match_id = match AND round_number = 2;
  answer := public.submit_online_battle_round_answer(match,future_token,unrelated_choice);
  PERFORM pg_temp.assert_true(answer->>'error' = 'deadlinePassed' AND answer->'battle'->>'state' = 'round_results'
    AND answer->'battle'->>'player_score' = '1' AND answer->'battle'->>'opponent_score' = '1', 'late requests persist timeout and score no unanswered points');

  FOR idx IN 3..5 LOOP
    PERFORM pg_temp.next_round(match,idx-1);
    current_token := (public.get_online_battle_round(match)->'question'->>'id')::uuid;
    SELECT choice_token INTO correct FROM battle_v3.round_choices WHERE match_id = match AND round_number = idx AND is_correct;
    SELECT choice_token INTO wrong FROM battle_v3.round_choices WHERE match_id = match AND round_number = idx AND NOT is_correct;
    PERFORM pg_temp.sign_in(2);
    PERFORM public.submit_online_battle_round_answer(match,current_token,wrong);
    PERFORM pg_temp.sign_in(1);
    PERFORM public.submit_online_battle_round_answer(match,current_token,correct);
  END LOOP;
  PERFORM pg_temp.next_round(match,5);
  PERFORM public.adjust_user_points(pg_temp.player(1), 20, 'presentation_test');
  UPDATE public.battle_rooms SET started_at = clock_timestamp() - interval '10 seconds' WHERE id = match;
  snapshot := public.get_online_battle_round(match);
  PERFORM pg_temp.assert_true(snapshot->>'state' = 'completed' AND snapshot->>'outcome' = 'win'
    AND snapshot->>'player_score' = '4' AND snapshot->>'opponent_score' = '1' AND snapshot->>'net_rp' = '16'
    AND snapshot->>'net_mc' = '50' AND snapshot->>'question' IS NULL, 'the slower player wins by score and receives the stored ranked settlement');
  PERFORM pg_temp.assert_true(snapshot->'summary'->>'rp_before' = '1000'
    AND snapshot->'summary'->>'rp_after' = '1016' AND snapshot->'summary'->>'placements_after' = '1'
    AND snapshot->'player'->>'rating' = '1000' AND snapshot->'opponent'->>'rating' = '1000'
    AND snapshot->'summary'->>'mc_before' = '200' AND snapshot->'summary'->>'mc_after' = '270'
    AND snapshot->'summary'->>'correct' = '4' AND snapshot->'summary'->>'incorrect' = '0'
    AND snapshot->'summary'->>'unanswered' = '1' AND (snapshot->'summary'->>'duration_seconds')::integer > 0,
    'presentation uses saved balances, ratings and grades independently of other activity');
  SET LOCAL ROLE authenticated;
  review := public.get_online_battle_review(match,'en');
  PERFORM pg_temp.assert_true(jsonb_array_length(review) = 5 AND review->0->'question'->>'question_text' = 'English stem'
    AND review->0->>'player_choice_id' IS NOT NULL AND review->1->>'player_choice_id' IS NULL
    AND review->0->>'explanation' = 'Saved English explanation' AND strpos(review::text, catalog_id::text) = 0,
    'terminal review returns projected transcripts in the requested language without canonical IDs');
  PERFORM pg_temp.sign_in(7);
  PERFORM pg_temp.expect_error(format('SELECT public.get_online_battle_review(%L)', match), '42501');
  PERFORM pg_temp.sign_in(1);
  PERFORM pg_temp.assert_true((SELECT wins = 1 AND losses = 0 AND current_win_streak = 1 FROM public.get_battle_player_stats()),
    'the authenticated lobby reads only its own ranked stats');
  RESET ROLE;
  PERFORM public.get_online_battle_round(match);
  PERFORM pg_temp.assert_true((SELECT count(*) = 2 FROM battle_v3.rating_history WHERE match_id = match)
    AND (SELECT count(*) = 2 AND bool_and(released_at IS NOT NULL) FROM battle_v3.battle_escrow WHERE match_id = match)
    AND (SELECT balance = 270 FROM public.profile_points WHERE user_id = pg_temp.player(1))
    AND (SELECT balance = 150 FROM public.profile_points WHERE user_id = pg_temp.player(2)), 'ranked rating and coin settlement happen once');
END;
$$;

DO $$
DECLARE
  created jsonb;
  match uuid;
  version uuid;
  snapshot jsonb;
BEGIN
  PERFORM pg_temp.sign_in(3);
  created := public.create_private_room(5, 15, NULL);
  match := (created->'room'->>'room_id')::uuid;
  version := (created->'room'->>'version')::uuid;
  PERFORM pg_temp.sign_in(4);
  PERFORM public.join_private_room(created->>'code');
  PERFORM public.set_private_room_ready(match,version,true);
  PERFORM pg_temp.sign_in(3);
  PERFORM public.set_private_room_ready(match,version,true);
  PERFORM pg_temp.assert_true(public.start_private_room(match,version)->>'state' = 'countdown', 'private rooms share the synchronized engine');
  UPDATE battle_v3.rounds SET starts_at = clock_timestamp() - interval '4 minutes', deadline_at = clock_timestamp() - interval '225 seconds'
  WHERE match_id = match AND round_number = 1;
  snapshot := public.get_online_battle_round(match);
  PERFORM pg_temp.assert_true(snapshot->>'state' = 'completed' AND snapshot->>'outcome' = 'draw'
    AND snapshot->>'player_score' = '0' AND snapshot->>'opponent_score' = '0' AND snapshot->>'net_mc' IS NULL AND snapshot->>'net_rp' IS NULL
    AND snapshot->'summary'->>'mc_before' IS NULL AND snapshot->'summary'->>'rp_after' IS NULL
    AND jsonb_array_length(public.get_online_battle_review(match)) = 5,
    'a late refetch advances unanswered rounds using the stored schedule and private play settles no economy');
  PERFORM pg_temp.assert_true(NOT EXISTS (SELECT 1 FROM battle_v3.rating_history WHERE match_id = match)
    AND NOT EXISTS (SELECT 1 FROM battle_v3.battle_escrow WHERE match_id = match), 'private matches never enter ranked settlement');
END;
$$;

SET LOCAL ROLE anon;
SELECT pg_temp.expect_error('SELECT public.get_online_battle_round(gen_random_uuid())', '42501');
SELECT pg_temp.assert_true(NOT EXISTS (SELECT 1 FROM public.answer_choices), 'anonymous reads cannot retrieve catalog keys');
RESET ROLE;

ROLLBACK;
