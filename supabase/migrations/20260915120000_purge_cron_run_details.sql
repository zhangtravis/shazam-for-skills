-- pg_cron records every run in cron.job_run_details and never deletes them.
-- coach-worker-recovery runs every 10 seconds, so that table grew by 8,640
-- rows (~1.5 MB) a day - measured 2026-09-15: 35,731 rows, 6 MB after four
-- days, on course for ~550 MB a year against a 500 MB free database quota.
-- A day of history is enough to debug a failed wake-up.
select cron.schedule(
  'purge-cron-run-details',
  '17 * * * *',
  $$delete from cron.job_run_details where end_time < now() - interval '1 day'$$
);
