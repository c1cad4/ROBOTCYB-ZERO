-- Apply only to the freshly created, dedicated delivery-pilot database.
CREATE TABLE delivery_pilot_run (
  id TEXT PRIMARY KEY NOT NULL,
  auth_sha256 TEXT NOT NULL,
  group_id INTEGER NOT NULL CHECK (group_id < 0),
  scheduled_at INTEGER NOT NULL,
  cron_spec TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  trigger_seen INTEGER,
  trigger_status TEXT,
  started_at INTEGER,
  finished_at INTEGER,
  news_started INTEGER NOT NULL DEFAULT 0 CHECK (news_started IN (0,1)),
  reminder_started INTEGER NOT NULL DEFAULT 0 CHECK (reminder_started IN (0,1)),
  news_receipt INTEGER,
  reminder_receipt INTEGER
);
