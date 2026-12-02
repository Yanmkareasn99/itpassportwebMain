BEGIN;

CREATE TABLE battle_v3.player_ratings (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  rating integer NOT NULL DEFAULT 1000,
  highest_rating integer NOT NULL DEFAULT 1000 CHECK (highest_rating >= rating AND highest_rating >= 1000),
  wins integer NOT NULL DEFAULT 0 CHECK (wins >= 0),
  losses integer NOT NULL DEFAULT 0 CHECK (losses >= 0),
  draws integer NOT NULL DEFAULT 0 CHECK (draws >= 0),
  matches_played integer NOT NULL DEFAULT 0 CHECK (matches_played = wins + losses + draws),
  placement_matches_completed integer NOT NULL DEFAULT 0
    CHECK (placement_matches_completed BETWEEN 0 AND LEAST(5, matches_played)),
  current_win_streak integer NOT NULL DEFAULT 0 CHECK (current_win_streak >= 0),
  longest_win_streak integer NOT NULL DEFAULT 0 CHECK (longest_win_streak BETWEEN current_win_streak AND wins),
  last_ranked_match_at timestamptz CHECK ((last_ranked_match_at IS NULL) = (matches_played = 0)),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE battle_v3.player_ratings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE battle_v3.player_ratings FROM PUBLIC, anon, authenticated;

CREATE FUNCTION battle_v3.initialize_player_rating()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  INSERT INTO battle_v3.player_ratings (user_id) VALUES (NEW.id)
  ON CONFLICT (user_id) DO NOTHING;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION battle_v3.initialize_player_rating() FROM PUBLIC, anon, authenticated;

-- Install the signup trigger before backfilling so concurrent signups cannot be missed.
CREATE TRIGGER initialize_battle_v3_player_rating
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION battle_v3.initialize_player_rating();

INSERT INTO battle_v3.player_ratings (user_id)
SELECT id FROM auth.users
ON CONFLICT (user_id) DO NOTHING;

CREATE FUNCTION public.get_player_rating()
RETURNS TABLE (rating integer, placement_matches_completed integer)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT player.rating, player.placement_matches_completed
  FROM battle_v3.player_ratings AS player
  WHERE player.user_id = auth.uid();
$$;

REVOKE EXECUTE ON FUNCTION public.get_player_rating() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_player_rating() TO authenticated;

COMMIT;
