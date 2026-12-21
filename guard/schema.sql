CREATE TABLE IF NOT EXISTS events (
 chat INTEGER NOT NULL, seq INTEGER NOT NULL, actor INTEGER NOT NULL,
 at INTEGER NOT NULL, kind TEXT NOT NULL, result TEXT NOT NULL DEFAULT 'claimed',
 PRIMARY KEY(chat,seq)
);
CREATE INDEX IF NOT EXISTS actor_events ON events(chat,actor,kind,at);
CREATE INDEX IF NOT EXISTS room_events ON events(chat,kind,at);
CREATE TABLE IF NOT EXISTS rooms(chat INTEGER PRIMARY KEY, locked_until INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS challenges (
 chat INTEGER NOT NULL, actor INTEGER NOT NULL, nonce TEXT NOT NULL,
 answer INTEGER NOT NULL, expires INTEGER NOT NULL, tries INTEGER NOT NULL,
 verified_until INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(chat,actor)
);
CREATE TABLE IF NOT EXISTS guard_poll (
 singleton INTEGER PRIMARY KEY CHECK(singleton=1), cursor INTEGER NOT NULL,
 updated_at INTEGER NOT NULL, state TEXT NOT NULL
);
-- Optional pilot case register; no message bodies, links or free-form notes.
CREATE TABLE IF NOT EXISTS guard_cases (
 chat INTEGER NOT NULL,
 case_id INTEGER NOT NULL,
 reporter INTEGER NOT NULL,
 target INTEGER NOT NULL,
 target_message INTEGER NOT NULL,
 category TEXT NOT NULL CHECK(category IN ('spam','scam','abuse','other')),
 state TEXT NOT NULL CHECK(state IN ('open','confirmed','dismissed','appealed')),
 created_at INTEGER NOT NULL,
 updated_at INTEGER NOT NULL,
 appealed_at INTEGER,
 PRIMARY KEY(chat,case_id),
 UNIQUE(chat,reporter,target_message)
);
CREATE INDEX IF NOT EXISTS guard_cases_reporter ON guard_cases(chat,reporter,created_at);
CREATE INDEX IF NOT EXISTS guard_cases_state ON guard_cases(chat,state,created_at);
-- Optional warning-only pilot. This is a room throttle, not a user log.
CREATE TABLE IF NOT EXISTS guard_notices (
 chat INTEGER PRIMARY KEY,
 attempted_at INTEGER NOT NULL,
 category TEXT NOT NULL CHECK(category IN ('phishing-review','link-mismatch','scam-review','flood','raid')),
 outcome TEXT NOT NULL CHECK(outcome IN ('uncertain','blocked','confirmed'))
);

-- Counts only; no new participant identifiers. Mixed join batches must be
-- measured by their population rather than just the number of service events.
CREATE TABLE IF NOT EXISTS guard_join_batches (
 chat INTEGER NOT NULL, seq INTEGER NOT NULL, at INTEGER NOT NULL,
 members INTEGER NOT NULL CHECK(members BETWEEN 1 AND 10000),
 PRIMARY KEY(chat,seq)
);
CREATE INDEX IF NOT EXISTS guard_join_batches_room ON guard_join_batches(chat,at);
