BEGIN;

INSERT INTO public.point_settings (key, value) VALUES ('ranked_base_wager', 50)
ON CONFLICT (key) DO NOTHING;

ALTER TABLE public.point_settings ADD CONSTRAINT ranked_base_wager_limit
  CHECK (key <> 'ranked_base_wager' OR value <= 1073741823);

ALTER TABLE battle_v3.settings ADD COLUMN offer_acceptance_seconds integer NOT NULL DEFAULT 10
  CHECK (offer_acceptance_seconds BETWEEN 1 AND 120);

CREATE TABLE battle_v3.ranked_wager_offers (
  match_id uuid PRIMARY KEY REFERENCES battle_v3.ranked_rating_snapshots(match_id) ON DELETE CASCADE,
  base_wager integer NOT NULL CHECK (base_wager BETWEEN 0 AND 1073741823),
  creator_placement integer NOT NULL CHECK (creator_placement BETWEEN 0 AND 5),
  opponent_placement integer NOT NULL CHECK (opponent_placement BETWEEN 0 AND 5),
  original_creator_win integer NOT NULL CHECK (original_creator_win >= 0),
  original_opponent_win integer NOT NULL CHECK (original_opponent_win >= 0),
  coins_if_creator_wins integer NOT NULL CHECK (coins_if_creator_wins BETWEEN 0 AND original_creator_win),
  coins_if_opponent_wins integer NOT NULL CHECK (coins_if_opponent_wins BETWEEN 0 AND original_opponent_win),
  expires_at timestamptz NOT NULL,
  creator_accepted_at timestamptz CHECK (creator_accepted_at < expires_at),
  opponent_accepted_at timestamptz CHECK (opponent_accepted_at < expires_at),
  cancellation_reason text CHECK (cancellation_reason IN ('offer_changed', 'declined', 'admissions_closed'))
);

CREATE TABLE battle_v3.battle_escrow (
  match_id uuid NOT NULL REFERENCES battle_v3.ranked_wager_offers(match_id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  amount integer NOT NULL CHECK (amount >= 0),
  reserved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  released_at timestamptz,
  net_change integer CHECK (net_change >= -amount),
  CHECK ((released_at IS NULL) = (net_change IS NULL)),
  PRIMARY KEY (match_id, user_id)
);

CREATE INDEX battle_escrow_user_id_idx ON battle_v3.battle_escrow (user_id);

-- The ranked queue consumes these requests after an accepted offer becomes unaffordable or stale.
CREATE TABLE battle_v3.ranked_requeue_requests (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  match_id uuid NOT NULL REFERENCES battle_v3.ranked_wager_offers(match_id) ON DELETE CASCADE,
  queued_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

ALTER TABLE battle_v3.ranked_wager_offers ENABLE ROW LEVEL SECURITY;
ALTER TABLE battle_v3.battle_escrow ENABLE ROW LEVEL SECURITY;
ALTER TABLE battle_v3.ranked_requeue_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE battle_v3.ranked_wager_offers, battle_v3.battle_escrow, battle_v3.ranked_requeue_requests
  FROM PUBLIC, anon, authenticated;

CREATE UNIQUE INDEX point_ledger_ranked_wager_once_idx
  ON public.point_ledger (user_id, (metadata->>'match_id'), reason)
  WHERE reason IN ('ranked_wager_lock', 'ranked_wager_refund', 'ranked_wager_win');

ALTER TABLE public.point_ledger ADD CONSTRAINT ranked_ledger_requires_match_id CHECK (
  reason NOT IN ('ranked_wager_lock', 'ranked_wager_refund', 'ranked_wager_win')
  OR nullif(metadata->>'match_id', '') IS NOT NULL
);

CREATE FUNCTION battle_v3.project_ranked_wager(
  creator_expected numeric, base_wager integer, creator_balance bigint, opponent_balance bigint
)
RETURNS TABLE (
  original_creator_win integer, original_opponent_win integer,
  effective_creator_win integer, effective_opponent_win integer
)
LANGUAGE plpgsql
IMMUTABLE STRICT
SET search_path = ''
AS $$
DECLARE
  scale_numerator numeric := 1;
  scale_denominator integer := 1;
BEGIN
  IF creator_expected NOT BETWEEN 0 AND 1 OR base_wager NOT BETWEEN 0 AND 1073741823
    OR creator_balance < 0 OR opponent_balance < 0 THEN
    RAISE EXCEPTION 'Invalid ranked wager inputs' USING ERRCODE = '22023';
  END IF;

  original_creator_win := round(2::numeric * base_wager * (1 - creator_expected))::integer;
  original_opponent_win := round(2::numeric * base_wager * creator_expected)::integer;

  -- Use the limiting player's affordability ratio as an exact fraction. Dividing before
  -- multiplying can round an exactly affordable amount below its intended integer value.
  IF creator_balance < original_opponent_win AND (
    opponent_balance >= original_creator_win
    OR creator_balance::numeric * original_creator_win <= opponent_balance::numeric * original_opponent_win
  ) THEN
    scale_numerator := creator_balance;
    scale_denominator := original_opponent_win;
  ELSIF opponent_balance < original_creator_win THEN
    scale_numerator := opponent_balance;
    scale_denominator := original_creator_win;
  END IF;

  effective_creator_win := div(original_creator_win * scale_numerator, scale_denominator)::integer;
  effective_opponent_win := div(original_opponent_win * scale_numerator, scale_denominator)::integer;
  RETURN NEXT;
END;
$$;

CREATE FUNCTION battle_v3.capture_ranked_wager()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  INSERT INTO battle_v3.ranked_wager_offers (
    match_id, base_wager, creator_placement, opponent_placement,
    original_creator_win, original_opponent_win, coins_if_creator_wins, coins_if_opponent_wins, expires_at
  )
  SELECT snapshot.match_id, rules.value, creator.placement_matches_completed, opponent.placement_matches_completed,
    wager.original_creator_win, wager.original_opponent_win, wager.effective_creator_win, wager.effective_opponent_win,
    clock_timestamp() + make_interval(secs => settings.offer_acceptance_seconds)
  FROM battle_v3.ranked_rating_snapshots AS snapshot
  JOIN battle_v3.player_ratings AS creator ON creator.user_id = snapshot.creator_id
  JOIN battle_v3.player_ratings AS opponent ON opponent.user_id = snapshot.opponent_id
  LEFT JOIN public.profile_points AS creator_wallet ON creator_wallet.user_id = snapshot.creator_id
  LEFT JOIN public.profile_points AS opponent_wallet ON opponent_wallet.user_id = snapshot.opponent_id
  JOIN public.point_settings AS rules ON rules.key = 'ranked_base_wager'
  JOIN battle_v3.settings AS settings ON settings.singleton
  CROSS JOIN LATERAL battle_v3.project_ranked_wager(
    snapshot.creator_expected, rules.value, coalesce(creator_wallet.balance, 0), coalesce(opponent_wallet.balance, 0)
  ) AS wager
  WHERE snapshot.match_id = NEW.id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ranked wager settings are unavailable' USING ERRCODE = '55000';
  END IF;
  DELETE FROM battle_v3.ranked_requeue_requests WHERE user_id IN (NEW.creator_id, NEW.opponent_id);
  RETURN NEW;
END;
$$;

-- PostgreSQL runs equally timed triggers by name. Capture the Elo snapshot before the wager.
CREATE TRIGGER capture_ranked_wager
  AFTER INSERT ON public.battle_rooms
  FOR EACH ROW WHEN (NEW.v3_mode = 'ranked')
  EXECUTE FUNCTION battle_v3.capture_ranked_wager();

CREATE FUNCTION battle_v3.lock_coin_wallets(creator uuid, opponent uuid)
RETURNS void
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.profile_points (user_id)
  SELECT user_id FROM (VALUES (creator), (opponent)) AS players(user_id) ORDER BY user_id
  ON CONFLICT (user_id) DO NOTHING;

  PERFORM 1 FROM public.profile_points
  WHERE user_id IN (creator, opponent) ORDER BY user_id FOR UPDATE;
END;
$$;

CREATE FUNCTION battle_v3.ranked_offer_view(target_room_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'match_id', room.id, 'state', room.v3_state, 'server_time', clock_timestamp(), 'expires_at', offer.expires_at,
    'cancellation_reason', offer.cancellation_reason,
    'reduced', offer.coins_if_creator_wins < offer.original_creator_win OR offer.coins_if_opponent_wins < offer.original_opponent_win,
    'you_accepted', CASE WHEN viewer.creator THEN offer.creator_accepted_at ELSE offer.opponent_accepted_at END IS NOT NULL,
    'opponent_accepted', CASE WHEN viewer.creator THEN offer.opponent_accepted_at ELSE offer.creator_accepted_at END IS NOT NULL,
    'player', CASE WHEN viewer.creator THEN profiles.creator ELSE profiles.opponent END,
    'opponent', CASE WHEN viewer.creator THEN profiles.opponent ELSE profiles.creator END,
    'win', jsonb_build_object(
      'rp', CASE WHEN viewer.creator THEN snapshot.creator_delta_if_win ELSE -snapshot.creator_delta_if_loss END,
      'mc', CASE WHEN viewer.creator THEN offer.coins_if_creator_wins ELSE offer.coins_if_opponent_wins END
    ),
    'loss', jsonb_build_object(
      'rp', CASE WHEN viewer.creator THEN snapshot.creator_delta_if_loss ELSE -snapshot.creator_delta_if_win END,
      'mc', CASE WHEN viewer.creator THEN -offer.coins_if_opponent_wins ELSE -offer.coins_if_creator_wins END
    ),
    'draw', jsonb_build_object('rp', CASE WHEN viewer.creator THEN snapshot.creator_delta_if_draw ELSE -snapshot.creator_delta_if_draw END, 'mc', 0),
    'net_mc', escrow.net_change, 'net_rp', history.rating_delta,
    'outcome', CASE
      WHEN history.outcome IN ('win', 'forfeit_win') THEN 'win'
      WHEN history.outcome IN ('loss', 'forfeit_loss') THEN 'loss'
      WHEN history.outcome = 'draw' THEN 'draw'
    END
  )
  FROM public.battle_rooms AS room
  JOIN battle_v3.ranked_rating_snapshots AS snapshot ON snapshot.match_id = room.id
  JOIN battle_v3.ranked_wager_offers AS offer ON offer.match_id = room.id
  LEFT JOIN public.profiles AS creator ON creator.id = room.creator_id
  LEFT JOIN public.profiles AS opponent ON opponent.id = room.opponent_id
  LEFT JOIN battle_v3.battle_escrow AS escrow ON escrow.match_id = room.id AND escrow.user_id = auth.uid()
  LEFT JOIN battle_v3.rating_history AS history ON history.match_id = room.id AND history.user_id = auth.uid()
  CROSS JOIN LATERAL (SELECT auth.uid() = room.creator_id AS creator) AS viewer
  CROSS JOIN LATERAL (SELECT
    jsonb_build_object('name', creator.name, 'avatar_url', creator.avatar_url,
      'rating', snapshot.creator_rating, 'placements', offer.creator_placement) AS creator,
    jsonb_build_object('name', opponent.name, 'avatar_url', opponent.avatar_url,
      'rating', snapshot.opponent_rating, 'placements', offer.opponent_placement) AS opponent
  ) AS profiles
  WHERE room.id = target_room_id AND room.v3_mode = 'ranked'
    AND auth.uid() IN (room.creator_id, room.opponent_id);
$$;

CREATE FUNCTION public.get_ranked_match_offer(target_room_id uuid DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  caller uuid := auth.uid();
  room_id uuid := target_room_id;
BEGIN
  IF caller IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501'; END IF;

  IF room_id IS NULL THEN
    SELECT match_id INTO room_id FROM battle_v3.ranked_match_slots WHERE user_id = caller;
  END IF;

  UPDATE public.battle_rooms AS room SET v3_state = 'expired'
  FROM battle_v3.ranked_wager_offers AS offer
  WHERE room.id = room_id AND offer.match_id = room.id AND room.v3_state = 'awaiting_acceptance'
    AND caller IN (room.creator_id, room.opponent_id) AND offer.expires_at <= clock_timestamp();

  RETURN battle_v3.ranked_offer_view(room_id);
END;
$$;

CREATE FUNCTION public.respond_to_ranked_offer(target_room_id uuid, accept_offer boolean)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  caller uuid := auth.uid();
  room public.battle_rooms;
  offer battle_v3.ranked_wager_offers;
  accepted_at timestamptz;
  cancellation text;
  hold record;
BEGIN
  SELECT * INTO room FROM public.battle_rooms WHERE id = target_room_id AND v3_mode = 'ranked'
    AND caller IN (creator_id, opponent_id) FOR UPDATE;

  IF NOT FOUND THEN RAISE EXCEPTION 'Ranked offer unavailable' USING ERRCODE = '42501'; END IF;
  IF accept_offer IS NULL THEN RAISE EXCEPTION 'A response is required' USING ERRCODE = '22023'; END IF;
  IF room.v3_state <> 'awaiting_acceptance' THEN RETURN battle_v3.ranked_offer_view(room.id); END IF;

  SELECT * INTO STRICT offer FROM battle_v3.ranked_wager_offers WHERE match_id = room.id;
  accepted_at := clock_timestamp();
  IF accepted_at >= offer.expires_at THEN
    UPDATE public.battle_rooms SET v3_state = 'expired' WHERE id = room.id;
    RETURN battle_v3.ranked_offer_view(room.id);
  END IF;

  IF NOT accept_offer THEN
    cancellation := 'declined';
  ELSIF NOT EXISTS (SELECT 1 FROM battle_v3.settings WHERE singleton AND enabled) THEN
    cancellation := 'admissions_closed';
  ELSE
    UPDATE battle_v3.ranked_wager_offers
    SET creator_accepted_at = CASE WHEN caller = room.creator_id THEN coalesce(creator_accepted_at, accepted_at) ELSE creator_accepted_at END,
        opponent_accepted_at = CASE WHEN caller = room.opponent_id THEN coalesce(opponent_accepted_at, accepted_at) ELSE opponent_accepted_at END
    WHERE match_id = room.id RETURNING * INTO offer;

    IF offer.creator_accepted_at IS NULL OR offer.opponent_accepted_at IS NULL THEN
      RETURN battle_v3.ranked_offer_view(room.id);
    END IF;

    PERFORM battle_v3.lock_ranked_ratings(room.creator_id, room.opponent_id);
    PERFORM battle_v3.lock_coin_wallets(room.creator_id, room.opponent_id);

    IF NOT EXISTS (
      SELECT 1 FROM battle_v3.ranked_rating_snapshots AS snapshot
      JOIN battle_v3.player_ratings AS creator ON creator.user_id = room.creator_id
      JOIN battle_v3.player_ratings AS opponent ON opponent.user_id = room.opponent_id
      JOIN public.profile_points AS creator_wallet ON creator_wallet.user_id = creator.user_id
      JOIN public.profile_points AS opponent_wallet ON opponent_wallet.user_id = opponent.user_id
      WHERE snapshot.match_id = room.id AND creator.rating = snapshot.creator_rating AND opponent.rating = snapshot.opponent_rating
        AND creator_wallet.balance >= offer.coins_if_opponent_wins AND opponent_wallet.balance >= offer.coins_if_creator_wins
    ) THEN cancellation := 'offer_changed'; END IF;
  END IF;

  IF cancellation IS NOT NULL THEN
    UPDATE battle_v3.ranked_wager_offers SET cancellation_reason = cancellation WHERE match_id = room.id;
    UPDATE public.battle_rooms SET v3_state = 'cancelled' WHERE id = room.id;
    IF cancellation = 'offer_changed' THEN
      INSERT INTO battle_v3.ranked_requeue_requests (user_id, match_id)
      VALUES (room.creator_id, room.id), (room.opponent_id, room.id)
      ON CONFLICT (user_id) DO UPDATE SET match_id = EXCLUDED.match_id, queued_at = EXCLUDED.queued_at;
    END IF;
    RETURN battle_v3.ranked_offer_view(room.id);
  END IF;

  FOR hold IN
    SELECT * FROM (VALUES (room.creator_id, offer.coins_if_opponent_wins), (room.opponent_id, offer.coins_if_creator_wins))
      AS holds (user_id, amount) ORDER BY user_id
  LOOP
    INSERT INTO battle_v3.battle_escrow (match_id, user_id, amount) VALUES (room.id, hold.user_id, hold.amount);
    IF hold.amount > 0 THEN
      PERFORM public.adjust_user_points(hold.user_id, -hold.amount, 'ranked_wager_lock', jsonb_build_object('match_id', room.id));
    END IF;
  END LOOP;

  UPDATE public.battle_rooms SET v3_state = 'ready' WHERE id = room.id;
  RETURN battle_v3.ranked_offer_view(room.id);
END;
$$;

CREATE FUNCTION battle_v3.guard_ranked_escrow()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF EXISTS (SELECT 1 FROM battle_v3.battle_escrow WHERE match_id = OLD.id AND released_at IS NULL) THEN
      RAISE EXCEPTION 'Release ranked escrow before deleting the match' USING ERRCODE = '55000';
    END IF;
    RETURN OLD;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM battle_v3.ranked_wager_offers AS offer
    JOIN battle_v3.battle_escrow AS creator ON creator.match_id = offer.match_id AND creator.user_id = OLD.creator_id
    JOIN battle_v3.battle_escrow AS opponent ON opponent.match_id = offer.match_id AND opponent.user_id = OLD.opponent_id
    WHERE offer.match_id = OLD.id AND offer.creator_accepted_at IS NOT NULL AND offer.opponent_accepted_at IS NOT NULL
      AND creator.released_at IS NULL AND opponent.released_at IS NULL
      AND creator.amount = offer.coins_if_opponent_wins AND opponent.amount = offer.coins_if_creator_wins
  ) THEN RAISE EXCEPTION 'Both acceptances and escrow are required' USING ERRCODE = '55000'; END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER require_ranked_escrow
  BEFORE UPDATE OF v3_state ON public.battle_rooms
  FOR EACH ROW WHEN (OLD.v3_mode = 'ranked' AND OLD.v3_state = 'awaiting_acceptance' AND NEW.v3_state = 'ready')
  EXECUTE FUNCTION battle_v3.guard_ranked_escrow();

CREATE TRIGGER protect_ranked_escrow
  BEFORE DELETE ON public.battle_rooms
  FOR EACH ROW WHEN (OLD.v3_mode = 'ranked')
  EXECUTE FUNCTION battle_v3.guard_ranked_escrow();

CREATE FUNCTION battle_v3.settle_ranked_escrow()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  hold battle_v3.battle_escrow;
  recipient uuid;
  transfer_amount integer;
BEGIN
  IF OLD.v3_state = 'awaiting_acceptance' THEN RETURN NEW; END IF;

  IF (SELECT count(*) FROM battle_v3.battle_escrow WHERE match_id = NEW.id AND released_at IS NULL) <> 2 THEN
    RAISE EXCEPTION 'Ranked match requires two unreleased reservations' USING ERRCODE = '55000';
  END IF;

  PERFORM battle_v3.lock_coin_wallets(NEW.creator_id, NEW.opponent_id);

  SELECT amount INTO transfer_amount FROM battle_v3.battle_escrow
  WHERE match_id = NEW.id AND user_id <> NEW.winner_id;

  FOR hold IN SELECT * FROM battle_v3.battle_escrow WHERE match_id = NEW.id ORDER BY user_id
  LOOP
    recipient := coalesce(NEW.winner_id, hold.user_id);
    IF hold.amount > 0 THEN
      PERFORM public.adjust_user_points(recipient, hold.amount,
        CASE WHEN recipient = hold.user_id THEN 'ranked_wager_refund' ELSE 'ranked_wager_win' END,
        jsonb_build_object('match_id', NEW.id, 'escrow_user_id', hold.user_id));
    END IF;

    UPDATE battle_v3.battle_escrow SET released_at = NEW.completed_at, net_change = CASE
      WHEN NEW.winner_id IS NULL THEN 0 WHEN NEW.winner_id = hold.user_id THEN transfer_amount ELSE -hold.amount END
    WHERE match_id = NEW.id AND user_id = hold.user_id;
  END LOOP;
  RETURN NEW;
END;
$$;

-- This runs after finalize_ranked_ratings, in the same transaction and rating-before-wallet lock order.
CREATE TRIGGER settle_ranked_escrow
  AFTER UPDATE OF v3_state ON public.battle_rooms
  FOR EACH ROW WHEN (NEW.v3_mode = 'ranked' AND NEW.v3_state IN ('completed', 'forfeited', 'cancelled', 'expired'))
  EXECUTE FUNCTION battle_v3.settle_ranked_escrow();

REVOKE EXECUTE ON FUNCTION battle_v3.project_ranked_wager(numeric, integer, bigint, bigint),
  battle_v3.capture_ranked_wager(), battle_v3.lock_coin_wallets(uuid, uuid), battle_v3.ranked_offer_view(uuid),
  battle_v3.guard_ranked_escrow(), battle_v3.settle_ranked_escrow(), public.get_ranked_match_offer(uuid),
  public.respond_to_ranked_offer(uuid, boolean) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.get_ranked_match_offer(uuid), public.respond_to_ranked_offer(uuid, boolean) TO authenticated;

COMMIT;
