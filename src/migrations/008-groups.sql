-- Groups: people who may send each other post without all being friends. A post to a group
-- is one ordinary message per member, so every printer keeps its own queue.
CREATE TABLE IF NOT EXISTS friend_groups (
 id TEXT PRIMARY KEY, name TEXT NOT NULL,
 owner_id TEXT NOT NULL REFERENCES users(id),
 -- The join link: whoever has it can become a member. The owner can replace it.
 code TEXT UNIQUE NOT NULL, created_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS friend_group_members (
 group_id TEXT NOT NULL REFERENCES friend_groups(id) ON DELETE CASCADE,
 user_id TEXT NOT NULL REFERENCES users(id),
 state TEXT NOT NULL CHECK(state IN ('invited','member')),
 invited_by TEXT REFERENCES users(id), created_at BIGINT NOT NULL,
 PRIMARY KEY(group_id,user_id)
);
CREATE INDEX IF NOT EXISTS friend_group_members_user ON friend_group_members(user_id);
-- group_id has no foreign key and group_name is a copy: post that is on its way, and the
-- sender's history, must survive a group that is renamed or deleted.
ALTER TABLE messages ADD COLUMN IF NOT EXISTS group_id TEXT;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS group_name TEXT;
-- Messages made by one press on "Stuur" share a send_id, so they show as one post.
ALTER TABLE messages ADD COLUMN IF NOT EXISTS send_id TEXT;
