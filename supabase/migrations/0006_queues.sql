-- Two job queues backing the MoCap/Coach worker split in
-- docs/design/README.md's system diagram: extract_jobs (api/ -> mocap
-- worker) and evaluate_jobs (mocap worker -> coach worker). Built on pgmq,
-- Supabase's hosted Postgres queue extension - not separate infrastructure,
-- just more Postgres, consistent with everything else in this schema.
--
-- api/ and workers/ talk to these through supabase-client's QueueStore,
-- which calls pgmq's functions the same way every other table in this repo
-- is read/written: supabase-js against the service-role key. No new
-- connection type, no direct psql/connection-string access needed.
--
-- MANUAL STEP THIS FILE CANNOT DO - the SQL below only works once BOTH of
-- these are done by hand in the Supabase dashboard (same category as every
-- migration in this repo already being pasted into Studio by hand):
--
--   1. Database -> Extensions -> enable "pgmq"
--   2. Project Settings -> API -> Exposed schemas -> add "pgmq_public"
--      (this is what makes pgmq's functions callable via supabase-js's
--      .schema('pgmq_public').rpc(...) - without it QueueStore gets a 404,
--      not a permissions error, the same "silent wrong assumption" trap
--      docs/PIPELINE.md already warns about for the storage bucket name)
--
-- Apply this file's SQL only after both of those are done.

create extension if not exists pgmq;

select pgmq.create('extract_jobs');
select pgmq.create('evaluate_jobs');
