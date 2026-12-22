CREATE TABLE IF NOT EXISTS project_quotes (
 mint TEXT PRIMARY KEY, fetched_at INTEGER NOT NULL, payload TEXT NOT NULL
);

-- Diagnostics and reserve ratios are deliberately separate from USD quotes.
CREATE TABLE IF NOT EXISTS project_quote_health (
 mint TEXT PRIMARY KEY,
 attempted_at INTEGER NOT NULL,
 outcome TEXT NOT NULL CHECK(outcome IN ('updated','unchanged','no_verified_usd')),
 rpc_fetched_at INTEGER,
 rpc_payload TEXT
);
