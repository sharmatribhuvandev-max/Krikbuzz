-- Small key/value store for server-generated settings (the VAPID key pair for web push),
-- so every instance and every restart signs pushes with the same keys.
CREATE TABLE app_settings (
  key   TEXT PRIMARY KEY,
  value JSONB NOT NULL
);

-- Browsers subscribed to wicket alerts for a match.
CREATE TABLE push_subscriptions (
  endpoint   TEXT PRIMARY KEY,
  match_id   TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  user_id    BIGINT REFERENCES users(id) ON DELETE CASCADE,
  p256dh     TEXT NOT NULL,
  auth       TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX push_subscriptions_match ON push_subscriptions (match_id);
