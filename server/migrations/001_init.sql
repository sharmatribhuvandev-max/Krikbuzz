CREATE TABLE users (
  id            BIGSERIAL PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  name          TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'fan' CHECK (role IN ('fan', 'admin')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE matches (
  id          TEXT PRIMARY KEY,
  title       TEXT NOT NULL,
  team_a      TEXT NOT NULL,
  team_b      TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'live' CHECK (status IN ('upcoming', 'live', 'completed')),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- One row per delivery. seq is the match-wide, gap-free ordering key used for replay.
CREATE TABLE balls (
  match_id     TEXT    NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  seq          INTEGER NOT NULL,
  innings      INTEGER NOT NULL,
  over         INTEGER NOT NULL,           -- 0-based over number
  ball_in_over INTEGER NOT NULL,           -- 1-based legal-ball index within the over
  batter       TEXT    NOT NULL,
  bowler       TEXT    NOT NULL,
  runs_bat     INTEGER NOT NULL DEFAULT 0,
  extras       INTEGER NOT NULL DEFAULT 0,
  extra_type   TEXT CHECK (extra_type IN ('wide', 'noball', 'bye', 'legbye')),
  is_wicket    BOOLEAN NOT NULL DEFAULT false,
  wicket_kind  TEXT,
  commentary   TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (match_id, seq)
);
