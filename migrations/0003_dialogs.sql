CREATE TABLE IF NOT EXISTS dialogs (
  id TEXT PRIMARY KEY,
  owner_id INTEGER NOT NULL,
  title TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 0 CHECK (active IN (0, 1)),
  created_at INTEGER NOT NULL,
  UNIQUE (owner_id, id)
);
CREATE UNIQUE INDEX IF NOT EXISTS dialogs_active_owner ON dialogs(owner_id) WHERE active = 1;
CREATE INDEX IF NOT EXISTS dialogs_owner_created ON dialogs(owner_id, created_at DESC, id);

CREATE TABLE IF NOT EXISTS dialog_turns (
  owner_id INTEGER NOT NULL,
  dialog_id TEXT NOT NULL,
  message_id INTEGER NOT NULL,
  prompt TEXT NOT NULL,
  answer TEXT NOT NULL,
  PRIMARY KEY (owner_id, message_id),
  FOREIGN KEY (owner_id, dialog_id) REFERENCES dialogs(owner_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS dialog_turns_history ON dialog_turns(owner_id, dialog_id, message_id);
