-- One-off: retire the Supabase Cron upkeep once a server with poll-driven upkeep is live.
--
-- Run this ONLY after production serves a build with poll-driven upkeep: /health must show
-- "migration": "005-declared-led.sql" or later (a `commit` field alone is not enough, older
-- builds have it too). Older servers still need Cron to stop stuck jobs and mark printers
-- offline. Paste it into the Supabase SQL editor; it is safe to run twice.
--
-- Afterwards the app keeps itself tidy: every printer poll and app refresh runs a short
-- sweep, and clean() runs at most every ten minutes. The /api/internal/maintenance
-- endpoint stays, so this can be undone by running infra/supabase-cron.sql again.

SELECT cron.unschedule(jobname) FROM cron.job
 WHERE jobname IN ('postfax-maintenance','postfax-cron-log-retention');
DELETE FROM cron.job_run_details WHERE jobid NOT IN (SELECT jobid FROM cron.job) AND command LIKE '%postfax%';
DROP FUNCTION IF EXISTS postfax.maintenance_due();
-- The Vault secrets postfax_maintenance_url and postfax_maintenance_token can be deleted
-- under Project Settings -> Vault once you are sure you will not re-enable Cron.
