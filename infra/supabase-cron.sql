CREATE OR REPLACE FUNCTION postfax.maintenance_due() RETURNS BOOLEAN
LANGUAGE sql SECURITY DEFINER SET search_path = postfax, pg_catalog AS $$
 SELECT EXISTS(SELECT 1 FROM deletions)
 OR EXISTS(SELECT 1 FROM jobs WHERE state IN ('dispatched','accepted','printing') AND deadline < extract(epoch from now())*1000)
 OR EXISTS(SELECT 1 FROM devices WHERE online=TRUE AND state_at < extract(epoch from now())*1000-150000)
 OR NOT EXISTS(SELECT 1 FROM maintenance_state WHERE name='main' AND ran_at > extract(epoch from now())*1000-900000)
 OR EXISTS(SELECT 1 FROM renders r WHERE expires>0 AND expires<extract(epoch from now())*1000 AND NOT EXISTS(SELECT 1 FROM messages m WHERE m.render_id=r.id AND m.state NOT IN ('printed','discarded')))
$$;
REVOKE ALL ON FUNCTION postfax.maintenance_due() FROM PUBLIC;
SELECT cron.schedule('postfax-maintenance','15 seconds',$job$
 SELECT net.http_post(
  url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name='postfax_maintenance_url'),
  headers := jsonb_build_object('Content-Type','application/json','Authorization','Bearer '||(SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name='postfax_maintenance_token')),
  body := '{}'::jsonb, timeout_milliseconds := 55000
 ) WHERE postfax.maintenance_due()
 AND NOT EXISTS(SELECT 1 FROM postfax.maintenance_leases WHERE name='main' AND expires>extract(epoch from now())*1000)
$job$);
SELECT cron.schedule('postfax-cron-log-retention','23 * * * *',$job$
 DELETE FROM cron.job_run_details WHERE jobid IN (SELECT jobid FROM cron.job WHERE jobname IN ('postfax-maintenance','postfax-cron-log-retention')) AND start_time<now()-interval '24 hours'
$job$);
