BEGIN;

CREATE SCHEMA battle_v3;
REVOKE ALL ON SCHEMA battle_v3 FROM PUBLIC, anon, authenticated;

CREATE TABLE battle_v3.settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  enabled boolean NOT NULL DEFAULT false
);
REVOKE ALL ON TABLE battle_v3.settings FROM PUBLIC, anon, authenticated;
INSERT INTO battle_v3.settings DEFAULT VALUES;

-- Training is local and has no representation in the online room engine.
CREATE TYPE battle_v3.online_mode AS ENUM ('ranked', 'private');
CREATE TYPE battle_v3.room_state AS ENUM (
  'awaiting_acceptance', 'private_room_waiting', 'ready', 'countdown',
  'active', 'round_results', 'completed', 'cancelled', 'expired', 'forfeited'
);

ALTER TABLE public.battle_rooms
  ADD COLUMN v3_mode battle_v3.online_mode,
  ADD COLUMN v3_state battle_v3.room_state,
  DROP CONSTRAINT battle_rooms_status_check,
  ADD CONSTRAINT battle_rooms_status_check
    CHECK (status IN ('waiting', 'active', 'completed', 'v3')),
  ADD CONSTRAINT battle_rooms_v3_isolation_check CHECK (
    CASE WHEN v3_mode IS NULL THEN
      v3_state IS NULL AND status <> 'v3'
    ELSE
      v3_state IS NOT NULL AND status = 'v3'
      AND wager_points = 0 AND cardinality(question_ids) = 0
      AND abandoning_user_id IS NULL AND abandonment_deadline_at IS NULL
    END
  );

-- Preserve the legacy room API and use a participant-scoped projection for V3.
CREATE POLICY battle_rooms_legacy_clients ON public.battle_rooms
  AS RESTRICTIVE FOR ALL TO anon, authenticated
  USING (v3_mode IS NULL) WITH CHECK (v3_mode IS NULL);

-- This legacy helper can return a room even when it has nothing to settle.
-- Revoke explicit role grants as well as the implicit PUBLIC grant.
REVOKE EXECUTE ON FUNCTION public.settle_battle_abandonment(uuid, boolean)
  FROM PUBLIC, anon, authenticated;

CREATE FUNCTION battle_v3.guard_room_lifecycle()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  allowed boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.v3_mode IS NULL THEN
      RETURN NEW;
    END IF;

    IF NOT EXISTS (SELECT 1 FROM battle_v3.settings WHERE singleton AND enabled) THEN
      RAISE EXCEPTION 'Battle V3 admissions are disabled' USING ERRCODE = '55000';
    END IF;

    CASE NEW.v3_mode
      WHEN 'ranked' THEN
        allowed := NEW.v3_state = 'awaiting_acceptance' AND NEW.opponent_id IS NOT NULL;
      WHEN 'private' THEN
        allowed := NEW.v3_state = 'private_room_waiting' AND NEW.opponent_id IS NULL;
    END CASE;
  ELSE
    IF NEW.v3_mode IS DISTINCT FROM OLD.v3_mode THEN
      RAISE EXCEPTION 'Battle mode is immutable' USING ERRCODE = '55000';
    END IF;
    IF OLD.v3_mode IS NULL THEN
      RETURN NEW;
    END IF;

    allowed := CASE OLD.v3_state
      WHEN 'awaiting_acceptance' THEN NEW.v3_state IN ('ready', 'cancelled', 'expired')
      WHEN 'private_room_waiting' THEN NEW.v3_state IN ('ready', 'cancelled', 'expired')
      WHEN 'ready' THEN NEW.v3_state = 'countdown'
        OR (OLD.v3_mode = 'private' AND NEW.v3_state IN ('private_room_waiting', 'cancelled'))
      WHEN 'countdown' THEN NEW.v3_state IN ('active', 'cancelled', 'forfeited')
      WHEN 'active' THEN NEW.v3_state IN ('round_results', 'cancelled', 'forfeited')
      WHEN 'round_results' THEN NEW.v3_state IN ('active', 'completed', 'cancelled', 'forfeited')
      ELSE false
    END;
  END IF;

  IF allowed IS NOT TRUE THEN
    RAISE EXCEPTION 'Invalid Battle V3 state transition' USING ERRCODE = '55000';
  END IF;

  IF NEW.creator_id IS NULL OR NEW.creator_id = NEW.opponent_id
    OR (NEW.v3_state IN ('ready', 'countdown', 'active', 'round_results', 'completed', 'forfeited')
        AND NEW.opponent_id IS NULL) THEN
    RAISE EXCEPTION 'Invalid Battle V3 participants' USING ERRCODE = '23514';
  END IF;

  IF (NEW.winner_id IS NOT NULL AND (
      NEW.v3_state NOT IN ('completed', 'forfeited')
      OR (NEW.winner_id IS DISTINCT FROM NEW.creator_id AND NEW.winner_id IS DISTINCT FROM NEW.opponent_id)
    )) OR (NEW.v3_state = 'forfeited' AND NEW.winner_id IS NULL) THEN
    RAISE EXCEPTION 'Invalid Battle V3 winner' USING ERRCODE = '23514';
  END IF;

  -- Row updates hold the match lock. Repeated finalization fails the state check,
  -- so future settlement writes in the same transaction are rolled back too.
  NEW.completed_at := CASE
    WHEN NEW.v3_state IN ('completed', 'cancelled', 'expired', 'forfeited') THEN statement_timestamp()
    ELSE NULL
  END;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION battle_v3.guard_room_lifecycle() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER battle_v3_guard_room_lifecycle
  BEFORE INSERT OR UPDATE OF v3_mode, v3_state, completed_at ON public.battle_rooms
  FOR EACH ROW EXECUTE FUNCTION battle_v3.guard_room_lifecycle();

CREATE FUNCTION public.get_battle_v3_state(target_room_id uuid)
RETURNS TABLE (room_id uuid, mode text, state text, completed_at timestamptz)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT room.id, room.v3_mode::text, room.v3_state::text, room.completed_at
  FROM public.battle_rooms AS room
  WHERE room.id = target_room_id
    AND room.v3_mode IS NOT NULL
    AND auth.uid() IN (room.creator_id, room.opponent_id);
$$;

REVOKE EXECUTE ON FUNCTION public.get_battle_v3_state(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_battle_v3_state(uuid) TO authenticated;

COMMIT;
