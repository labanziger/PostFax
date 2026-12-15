-- Friends edition: device logs, auto-print, retry bookkeeping, and self-healing queues.
CREATE TABLE IF NOT EXISTS device_logs (
 id BIGSERIAL PRIMARY KEY,
 device_id TEXT NOT NULL,
 at BIGINT NOT NULL,
 source TEXT NOT NULL DEFAULT 'server',
 level TEXT NOT NULL DEFAULT 'info',
 message TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS device_logs_device ON device_logs(device_id, id DESC);
ALTER TABLE devices ADD COLUMN IF NOT EXISTS auto_print BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE messages ADD COLUMN IF NOT EXISTS last_attempt_at BIGINT NOT NULL DEFAULT 0;
ALTER TABLE releases ADD COLUMN IF NOT EXISTS notes TEXT;

-- An 'uncertain' job used to block its printer until someone resolved it by hand,
-- and nobody could resolve a stuck claim slip. Failed attempts no longer block.
UPDATE commands SET state='cancelled', error='unstuck' WHERE state IN ('queued','sending') AND job_id IN (SELECT id FROM jobs WHERE state='uncertain');
UPDATE jobs SET state='failed', error=coalesce(error,'uncertain') WHERE state='uncertain';
-- Personal mail that failed goes back into the queue: the next press prints it again.
UPDATE messages SET state='pending' WHERE kind='personal' AND state IN ('uncertain','failed');
-- Stuck setup/diagnostic slips are dropped; a fresh claim slip is issued automatically.
UPDATE jobs SET state='cancelled', error='unstuck' WHERE state='authorized' AND message_id IN (SELECT id FROM messages WHERE kind<>'personal' AND state IN ('authorized','uncertain','failed'));
UPDATE messages SET state='discarded', error=coalesce(error,'unstuck') WHERE kind<>'personal' AND state IN ('authorized','uncertain','failed');
INSERT INTO deletions(render_id,created_at) SELECT render_id, 0 FROM messages WHERE state='discarded' AND render_id IS NOT NULL ON CONFLICT DO NOTHING;
UPDATE devices SET claim_issued_at=0 WHERE owner_id IS NULL;
