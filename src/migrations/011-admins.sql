-- Admins are switched on in Beheer, by another admin. As long as nobody is one, the old rule
-- holds (see isAdmin in api.js), so a new installation can choose its first.
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_admin BOOLEAN NOT NULL DEFAULT FALSE;
-- The two people who make PostFax, by the hash of their username because this repo is public.
UPDATE users SET is_admin=TRUE WHERE encode(sha256(convert_to(username,'UTF8')),'hex') IN (
 '5983f9018860696867898ea35c8d17d374e141cf4b289625fa3bff251773a8eb',
 'b25af62a6914799a56c5134d3298966acc1e0d3872cd161b0c369cbe16287f61');
