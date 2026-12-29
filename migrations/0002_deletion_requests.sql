-- Separate one-time short-lived authorization for destructive user data removal.
CREATE TABLE deletion_requests (
  owner_id INTEGER PRIMARY KEY NOT NULL,
  token TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX deletion_requests_expires ON deletion_requests(expires_at);
