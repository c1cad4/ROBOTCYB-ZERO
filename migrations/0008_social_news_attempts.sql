-- One durable reservation per chat and release; it survives changes to /social.
CREATE TABLE IF NOT EXISTS social_news_attempts (
  chat_id INTEGER NOT NULL,
  release_id INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('started', 'confirmed', 'unknown')),
  attempted_at INTEGER NOT NULL,
  telegram_message_id INTEGER,
  PRIMARY KEY (chat_id, release_id)
) WITHOUT ROWID;

-- Preserve older successful sends recorded under the previous design.
INSERT OR IGNORE INTO social_news_attempts(chat_id, release_id, state, attempted_at)
SELECT e.owner_id, j.value, 'confirmed', e.created_at
FROM everyday_items AS e, json_each(
  CASE WHEN json_valid(e.content) THEN json_extract(e.content, '$.seen') END
) AS j
WHERE e.owner_id < 0 AND e.message_id = -8
  AND e.kind = 'note' AND e.title = 'RobotCYB · Сообщество 1'
  AND j.type = 'integer' AND j.value > 0;
