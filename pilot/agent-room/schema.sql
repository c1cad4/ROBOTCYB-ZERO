-- Apply only to the database bound as AGENT_ROOM_DB for the closed pilot.
CREATE TABLE IF NOT EXISTS agent_room_attempts (
  chat_id INTEGER NOT NULL,
  receiver TEXT NOT NULL,
  incoming_id INTEGER NOT NULL,
  started_at INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('started','confirmed','unknown')),
  telegram_message_id INTEGER,
  PRIMARY KEY(chat_id, receiver, incoming_id)
);
CREATE INDEX IF NOT EXISTS agent_room_attempts_rate ON agent_room_attempts(chat_id, receiver, started_at);
CREATE TABLE IF NOT EXISTS agent_room_cursors (
  bot TEXT PRIMARY KEY,
  next_update INTEGER NOT NULL
);
