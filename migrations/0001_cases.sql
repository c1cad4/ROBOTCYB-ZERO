CREATE TABLE cases (
  id TEXT PRIMARY KEY NOT NULL,
  owner_id INTEGER NOT NULL,
  source_message_id INTEGER NOT NULL,
  title TEXT NOT NULL,
  source_text TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('draft', 'saved')),
  created_at INTEGER NOT NULL,
  saved_at INTEGER,
  UNIQUE (owner_id, source_message_id)
);

CREATE INDEX cases_owner_state_saved ON cases (owner_id, state, saved_at DESC, id DESC);
CREATE INDEX cases_state_created ON cases (state, created_at);
