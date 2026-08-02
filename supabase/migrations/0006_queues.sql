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
-- MANUAL STEP THIS FILE CANNOT DO - Queues is a managed Supabase
-- integration, not a generic "enable an extension, expose a schema" flow
-- (an earlier version of this comment said otherwise - corrected against
-- the actual Queues quickstart docs, not assumed from the generic custom-
-- schema pattern):
--
--   1. Dashboard -> Integrations -> Queues Postgres Module -> enable pgmq
--   2. Dashboard -> Queues -> Settings -> enable "Expose Queues via
--      PostgREST" (THIS is what creates the pgmq_public schema and makes
--      it callable via supabase-js's .schema('pgmq_public').rpc(...) -
--      without it QueueStore gets a 404, not a permissions error, the same
--      "silent wrong assumption" trap docs/PIPELINE.md already warns about
--      for the storage bucket name)
--
-- QueueStore only ever uses the service-role key (bypasses RLS), so the
-- Quickstart's per-role Select/Insert/Update/Delete toggles and per-queue
-- RLS policies (meant for anon/authenticated client access) should not be
-- needed here - not yet empirically confirmed, revisit if the service role
-- gets a permission-denied error rather than the 404 pattern above.
--
-- Apply this file's SQL only after both dashboard steps above are done.

create extension if not exists pgmq;

select pgmq.create('extract_jobs');
select pgmq.create('evaluate_jobs');
