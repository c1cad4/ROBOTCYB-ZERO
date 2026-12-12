CREATE TABLE IF NOT EXISTS external_subscriptions (
  owner_id INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('pool', 'x')),
  target TEXT NOT NULL,
  label TEXT NOT NULL,
  threshold REAL NOT NULL DEFAULT 0,
  cursor TEXT,
  paused INTEGER NOT NULL DEFAULT 0,
  lease_until INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (owner_id, kind, target, threshold)
);
