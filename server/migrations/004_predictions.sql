-- One prediction per fan per over. `game` is filled in by the server (the demo match loops).
CREATE TABLE predictions (
  id          BIGSERIAL PRIMARY KEY,
  match_id    TEXT    NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  game        INTEGER NOT NULL,
  innings     INTEGER NOT NULL CHECK (innings BETWEEN 1 AND 2),
  over        INTEGER NOT NULL CHECK (over >= 0),
  user_id     BIGINT  NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  bucket      TEXT    NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
  points      INTEGER,            -- NULL until the over has been scored
  over_runs   INTEGER,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  scored_at   TIMESTAMPTZ,
  -- The database, not the API, guarantees "one prediction per fan per over".
  CONSTRAINT predictions_one_per_over UNIQUE (match_id, game, innings, over, user_id)
);

CREATE INDEX predictions_over_idx ON predictions (match_id, game, innings, over) WHERE points IS NULL;
CREATE INDEX predictions_leaderboard_idx ON predictions (match_id, user_id) WHERE points IS NOT NULL;
