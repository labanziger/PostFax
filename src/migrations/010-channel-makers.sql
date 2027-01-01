-- Who may run channels and see the Redactie: admins by name (ADMIN_USERNAMES), and the
-- accounts an admin switches on in Beheer.
ALTER TABLE users ADD COLUMN IF NOT EXISTS channel_maker BOOLEAN NOT NULL DEFAULT FALSE;
