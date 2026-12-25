-- Blocked messages are kept (hidden) so moderation decisions can be reviewed.
CREATE TABLE chat_messages (
  id           BIGSERIAL PRIMARY KEY,
  match_id     TEXT   NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  user_id      BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text         TEXT   NOT NULL CHECK (char_length(text) BETWEEN 1 AND 280),
  status       TEXT   NOT NULL DEFAULT 'visible' CHECK (status IN ('visible', 'blocked', 'deleted')),
  moderation   TEXT,  -- reason and source when blocked
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX chat_messages_match_idx ON chat_messages (match_id, id DESC) WHERE status = 'visible';
