-- Channels ("abonnementen"): people subscribe, and what an editor posts comes out of every
-- subscriber's printer. An issue is one print file, shared by one ordinary message per
-- subscriber, so every printer keeps its own queue.
CREATE TABLE IF NOT EXISTS channels (
 id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
 owner_id TEXT NOT NULL REFERENCES users(id),
 -- Public: anyone can find it. Private: only with the link (/abonnement/<code>).
 public BOOLEAN NOT NULL DEFAULT FALSE, code TEXT UNIQUE NOT NULL,
 -- An issue that still waits after this many days is thrown away. NULL: it keeps waiting.
 keep_days INTEGER CHECK(keep_days BETWEEN 1 AND 365),
 -- Stopped by an admin: nobody can find it, subscribe or post.
 suspended_at BIGINT, created_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS channel_editors (
 channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
 user_id TEXT NOT NULL REFERENCES users(id), created_at BIGINT NOT NULL,
 PRIMARY KEY(channel_id,user_id)
);
CREATE INDEX IF NOT EXISTS channel_editors_user ON channel_editors(user_id);
CREATE TABLE IF NOT EXISTS channel_subscribers (
 channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
 user_id TEXT NOT NULL REFERENCES users(id), paused BOOLEAN NOT NULL DEFAULT FALSE,
 -- Editors of a private channel see who subscribes, of a public one only how many. This
 -- is what the subscriber was told, so it holds when the channel changes later.
 named BOOLEAN NOT NULL DEFAULT FALSE, created_at BIGINT NOT NULL,
 PRIMARY KEY(channel_id,user_id)
);
CREATE INDEX IF NOT EXISTS channel_subscribers_user ON channel_subscribers(user_id);
-- A key posts to this one channel and does nothing else. Only its hash is kept.
CREATE TABLE IF NOT EXISTS channel_keys (
 id TEXT PRIMARY KEY, channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
 user_id TEXT NOT NULL REFERENCES users(id), label TEXT NOT NULL, token_hash TEXT UNIQUE NOT NULL,
 created_at BIGINT NOT NULL, last_used_at BIGINT
);
CREATE TABLE IF NOT EXISTS channel_issues (
 id TEXT PRIMARY KEY, seq BIGSERIAL UNIQUE NOT NULL,
 channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
 author_id TEXT NOT NULL REFERENCES users(id),
 -- The sender's own id for this issue: sending it again never prints it twice.
 ref TEXT, title TEXT NOT NULL DEFAULT '', digest TEXT NOT NULL, height INTEGER NOT NULL,
 -- 'sending' until every subscriber has a message; maintenance picks up what stopped halfway.
 state TEXT NOT NULL CHECK(state IN ('sending','sent','withdrawn')),
 public BOOLEAN NOT NULL, render_id TEXT, png BYTEA,
 created_at BIGINT NOT NULL, expires_at BIGINT, UNIQUE(channel_id,ref)
);
CREATE INDEX IF NOT EXISTS channel_issues_recent ON channel_issues(channel_id,seq DESC);
CREATE INDEX IF NOT EXISTS channel_issues_sending ON channel_issues(seq) WHERE state='sending';
CREATE TABLE IF NOT EXISTS channel_reports (
 channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
 user_id TEXT NOT NULL REFERENCES users(id), reason TEXT NOT NULL, created_at BIGINT NOT NULL,
 PRIMARY KEY(channel_id,user_id)
);
-- No foreign keys and a copied name, like groups: history survives the end of a channel.
ALTER TABLE messages ADD COLUMN IF NOT EXISTS issue_id TEXT;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS channel_id TEXT;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS channel_name TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS messages_issue ON messages(issue_id,recipient_id) WHERE issue_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS messages_channel ON messages(channel_id,recipient_id) WHERE channel_id IS NOT NULL;
