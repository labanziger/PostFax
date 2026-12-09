CREATE TABLE IF NOT EXISTS users (
 id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL, display_name TEXT NOT NULL,
 password_hash TEXT NOT NULL, bio TEXT NOT NULL DEFAULT '', avatar TEXT,
 discoverable BOOLEAN NOT NULL DEFAULT TRUE, created_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (sid TEXT PRIMARY KEY, data JSONB NOT NULL, expires BIGINT NOT NULL);
CREATE TABLE IF NOT EXISTS relationships (
 a TEXT REFERENCES users(id), b TEXT REFERENCES users(id), requester TEXT REFERENCES users(id),
 state TEXT NOT NULL CHECK(state IN ('pending','accepted','declined','blocked')),
 blocked_by TEXT REFERENCES users(id), updated_at BIGINT NOT NULL,
 PRIMARY KEY(a,b), CHECK(a < b)
);
CREATE TABLE IF NOT EXISTS devices (
 id TEXT PRIMARY KEY, credential_hash TEXT, owner_id TEXT REFERENCES users(id),
 name TEXT NOT NULL DEFAULT 'Mijn PostFax', online BOOLEAN NOT NULL DEFAULT FALSE,
 state JSONB NOT NULL DEFAULT '{}', state_at BIGINT NOT NULL DEFAULT 0,
 connected_at BIGINT NOT NULL DEFAULT 0, boot_epoch INTEGER NOT NULL DEFAULT 0,
 last_uptime BIGINT NOT NULL DEFAULT 0, credential_reset_until BIGINT NOT NULL DEFAULT 0,
 desired_led TEXT NOT NULL DEFAULT 'off', last_led TEXT, claim_issued_at BIGINT NOT NULL DEFAULT 0,
 designated BOOLEAN NOT NULL DEFAULT TRUE, created_at BIGINT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS one_receiving_device ON devices(owner_id) WHERE owner_id IS NOT NULL AND designated=TRUE;
CREATE TABLE IF NOT EXISTS renders (
 id TEXT PRIMARY KEY, user_id TEXT REFERENCES users(id), device_id TEXT REFERENCES devices(id),
 height INTEGER NOT NULL CHECK(height BETWEEN 1 AND 3900), digest TEXT NOT NULL,
 created_at BIGINT NOT NULL, expires BIGINT NOT NULL, purpose TEXT NOT NULL DEFAULT 'personal'
);
CREATE TABLE IF NOT EXISTS claims (
 token_hash TEXT PRIMARY KEY, device_id TEXT NOT NULL REFERENCES devices(id),
 expires BIGINT NOT NULL, consumed_by TEXT REFERENCES users(id), render_id TEXT REFERENCES renders(id)
);
CREATE TABLE IF NOT EXISTS batches (
 id TEXT PRIMARY KEY, device_id TEXT NOT NULL REFERENCES devices(id), kind TEXT NOT NULL,
 state TEXT NOT NULL DEFAULT 'active', created_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS messages (
 id TEXT PRIMARY KEY, position BIGSERIAL UNIQUE NOT NULL, sender_id TEXT REFERENCES users(id),
 recipient_id TEXT REFERENCES users(id), device_id TEXT NOT NULL REFERENCES devices(id),
 render_id TEXT REFERENCES renders(id), kind TEXT NOT NULL DEFAULT 'personal',
 state TEXT NOT NULL CHECK(state IN ('pending','authorized','dispatched','accepted','printing','printed','failed','uncertain','discarded')),
 height INTEGER NOT NULL, created_at BIGINT NOT NULL, printed_at BIGINT, error TEXT
);
CREATE INDEX IF NOT EXISTS device_queue ON messages(device_id, position) WHERE state NOT IN ('printed','discarded');
CREATE TABLE IF NOT EXISTS jobs (
 id TEXT PRIMARY KEY, message_id TEXT NOT NULL REFERENCES messages(id), device_id TEXT NOT NULL REFERENCES devices(id),
 batch_id TEXT REFERENCES batches(id), state TEXT NOT NULL, created_at BIGINT NOT NULL,
 dispatched_at BIGINT, deadline BIGINT, error TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS one_inflight ON jobs(device_id) WHERE state IN ('dispatched','accepted','printing','uncertain');
CREATE INDEX IF NOT EXISTS jobs_queue ON jobs(device_id,created_at);
CREATE TABLE IF NOT EXISTS commands (
 id TEXT PRIMARY KEY, device_id TEXT NOT NULL REFERENCES devices(id), job_id TEXT REFERENCES jobs(id),
 type TEXT NOT NULL, payload JSONB NOT NULL, state TEXT NOT NULL DEFAULT 'queued',
 created_at BIGINT NOT NULL, sent_at BIGINT, ack_at BIGINT, error TEXT
);
CREATE TABLE IF NOT EXISTS attempts (
 id TEXT PRIMARY KEY, job_id TEXT NOT NULL REFERENCES jobs(id), command_id TEXT REFERENCES commands(id),
 created_at BIGINT NOT NULL, state TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS events (
 event_key TEXT PRIMARY KEY, device_id TEXT REFERENCES devices(id), type TEXT NOT NULL,
 seq BIGINT, boot_epoch INTEGER NOT NULL, received_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS notifications (
 id TEXT PRIMARY KEY, user_id TEXT REFERENCES users(id), kind TEXT NOT NULL, created_at BIGINT NOT NULL, seen BOOLEAN DEFAULT FALSE
);
CREATE TABLE IF NOT EXISTS deletions (
 render_id TEXT PRIMARY KEY, created_at BIGINT NOT NULL, tries INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS releases (
 id TEXT PRIMARY KEY, board TEXT NOT NULL, version TEXT NOT NULL, sha256 TEXT NOT NULL,
 size INTEGER NOT NULL, created_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS ota_deployments (
 id TEXT PRIMARY KEY, device_id TEXT REFERENCES devices(id), release_id TEXT REFERENCES releases(id),
 command_id TEXT REFERENCES commands(id), state TEXT NOT NULL, error TEXT, created_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS audit (
 id BIGSERIAL PRIMARY KEY, actor TEXT, action TEXT NOT NULL, target TEXT, created_at BIGINT NOT NULL
);
