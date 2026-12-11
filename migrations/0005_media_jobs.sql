CREATE TABLE IF NOT EXISTS media_jobs (
  owner_id INTEGER NOT NULL,
  message_id INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('voice', 'document')),
  payload TEXT,
  created_at INTEGER NOT NULL,
  ready_at INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending', 'running', 'done', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  lease_until INTEGER,
  PRIMARY KEY (owner_id, message_id)
);
CREATE INDEX IF NOT EXISTS media_jobs_ready ON media_jobs(state, ready_at, lease_until);
CREATE INDEX IF NOT EXISTS media_jobs_owner_time ON media_jobs(owner_id, created_at);
