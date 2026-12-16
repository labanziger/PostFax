-- Waves ("zwaai"): a friend's printer glows pink for a few minutes. Sent from the app or
-- with a long press on your own printer; a short press while it glows waves back.
CREATE TABLE IF NOT EXISTS waves (
 id TEXT PRIMARY KEY,
 from_user TEXT NOT NULL REFERENCES users(id),
 to_user TEXT NOT NULL REFERENCES users(id),
 via TEXT NOT NULL DEFAULT 'app',
 delivered BOOLEAN NOT NULL DEFAULT FALSE,
 created_at BIGINT NOT NULL,
 seen_at BIGINT
);
CREATE INDEX IF NOT EXISTS waves_to ON waves(to_user, created_at DESC);
CREATE INDEX IF NOT EXISTS waves_from ON waves(from_user, created_at DESC);
