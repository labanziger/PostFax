ALTER TABLE devices ADD COLUMN IF NOT EXISTS http_boot_id TEXT;
CREATE TABLE IF NOT EXISTS device_http_sessions (
 token_hash TEXT PRIMARY KEY, device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
 boot_id TEXT NOT NULL, expires BIGINT NOT NULL, created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS device_http_sessions_device ON device_http_sessions(device_id);
CREATE TABLE IF NOT EXISTS device_http_requests (
 device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE, boot_id TEXT NOT NULL,
 request_id TEXT NOT NULL, created_at BIGINT NOT NULL, PRIMARY KEY(device_id,boot_id,request_id)
);
CREATE TABLE IF NOT EXISTS pilot_invites (
 token_hash TEXT PRIMARY KEY, expires BIGINT NOT NULL, used_by TEXT REFERENCES users(id),
 created_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS rate_limit_buckets (
 key TEXT NOT NULL, bucket BIGINT NOT NULL, hits INTEGER NOT NULL, expires BIGINT NOT NULL,
 PRIMARY KEY(key,bucket)
);
CREATE TABLE IF NOT EXISTS maintenance_leases (
 name TEXT PRIMARY KEY, owner TEXT NOT NULL, expires BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS maintenance_state (
 name TEXT PRIMARY KEY, ran_at BIGINT NOT NULL
);
