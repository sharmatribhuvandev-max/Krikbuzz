-- Match settings and an atomic per-match sequence counter.
ALTER TABLE matches
  ADD COLUMN overs_per_innings INTEGER NOT NULL DEFAULT 20 CHECK (overs_per_innings BETWEEN 1 AND 50),
  ADD COLUMN last_seq          INTEGER NOT NULL DEFAULT 0;

-- The demo match loops forever: each loop is a new "game" on the same match id,
-- while seq keeps increasing across games so replay-by-seq always works.
ALTER TABLE balls
  ADD COLUMN game INTEGER NOT NULL DEFAULT 1;

-- ball_in_over = legal balls bowled in the over once this delivery is complete;
-- a wide or no-ball repeats the previous count (0 if it is the first delivery).
COMMENT ON COLUMN balls.ball_in_over IS 'Legal balls in the over after this delivery; wides/no-balls do not advance it';

ALTER TABLE balls
  ADD CONSTRAINT balls_runs_nonneg CHECK (runs_bat >= 0 AND extras >= 0),
  ADD CONSTRAINT balls_ball_in_over_range CHECK (ball_in_over BETWEEN 0 AND 6);

CREATE INDEX balls_match_game_idx ON balls (match_id, game);

INSERT INTO matches (id, title, team_a, team_b, status, overs_per_innings)
VALUES ('demo', 'Mumbai Mavericks vs Chennai Chargers', 'Mumbai Mavericks', 'Chennai Chargers', 'live', 5)
ON CONFLICT (id) DO NOTHING;
