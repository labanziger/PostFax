-- Command-line access for debugging printers (scripts/pfx.js): an admin makes a key in
-- Beheer and sends it as `Authorization: Bearer pfx_…`. Only the hash is stored.
CREATE TABLE IF NOT EXISTS api_tokens (
 id TEXT PRIMARY KEY,
 user_id TEXT NOT NULL REFERENCES users(id),
 token_hash TEXT UNIQUE NOT NULL,
 label TEXT NOT NULL,
 created_at BIGINT NOT NULL,
 last_used_at BIGINT
);
-- While watch_until is in the future the printer polls every 2 s, so its logs and
-- commands arrive within seconds during a debug session.
ALTER TABLE devices ADD COLUMN IF NOT EXISTS watch_until BIGINT NOT NULL DEFAULT 0;
