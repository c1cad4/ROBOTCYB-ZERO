CREATE TABLE IF NOT EXISTS everyday_items (
  id TEXT PRIMARY KEY NOT NULL,
  owner_id INTEGER NOT NULL,
  message_id INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('note', 'document', 'journal', 'reminder')),
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('draft', 'saved', 'sent')),
  created_at INTEGER NOT NULL,
  due_at INTEGER,
  lease_until INTEGER,
  UNIQUE (owner_id, message_id, kind)
);
CREATE INDEX IF NOT EXISTS everyday_owner ON everyday_items(owner_id, state, created_at);
CREATE INDEX IF NOT EXISTS everyday_due ON everyday_items(kind, state, due_at);
