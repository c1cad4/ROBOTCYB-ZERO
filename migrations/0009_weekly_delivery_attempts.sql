-- No history text in receipts. Deleting the owner profile deletes its attempts.
CREATE TABLE IF NOT EXISTS weekly_delivery_attempts (
  owner_id INTEGER NOT NULL,
  local_week INTEGER NOT NULL,
  profile_id TEXT NOT NULL REFERENCES everyday_items(id) ON DELETE CASCADE,
  epoch TEXT,
  state TEXT NOT NULL CHECK (state IN ('started', 'confirmed', 'unknown', 'failed', 'throttled')),
  attempted_at INTEGER NOT NULL,
  telegram_message_id INTEGER,
  accepted_at INTEGER,
  retry_at INTEGER,
  PRIMARY KEY (owner_id, local_week),
  CHECK (state <> 'throttled' OR retry_at IS NOT NULL),
  CHECK (state <> 'confirmed' OR (
    telegram_message_id IS NOT NULL AND telegram_message_id > 0 AND accepted_at IS NOT NULL
  ))
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS weekly_delivery_profile ON weekly_delivery_attempts(profile_id);

-- Keep a short deduplication window per account without growing indefinitely.
CREATE TRIGGER IF NOT EXISTS weekly_delivery_prune AFTER INSERT ON weekly_delivery_attempts
BEGIN
  DELETE FROM weekly_delivery_attempts
  WHERE owner_id = NEW.owner_id AND local_week < NEW.local_week - 1814400000;
END;
