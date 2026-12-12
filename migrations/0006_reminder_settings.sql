CREATE TABLE IF NOT EXISTS reminder_settings (
  owner_id INTEGER PRIMARY KEY,
  timezone TEXT NOT NULL
);
ALTER TABLE everyday_items ADD COLUMN timezone TEXT;
ALTER TABLE everyday_items ADD COLUMN repeats_left INTEGER NOT NULL DEFAULT 0;
