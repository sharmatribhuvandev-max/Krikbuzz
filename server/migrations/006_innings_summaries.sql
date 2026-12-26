-- One summary per completed innings of each game (G2). Written once; the primary key
-- makes concurrent writers (two instances, a retry) harmless.
CREATE TABLE innings_summaries (
  match_id   TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  game       INT  NOT NULL,
  innings    INT  NOT NULL CHECK (innings IN (1, 2)),
  summary    JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (match_id, game, innings)
);
