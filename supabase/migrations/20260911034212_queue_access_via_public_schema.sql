-- Queue access that does not depend on a dashboard toggle.
--
-- 0006_queues.sql documents a manual step - Dashboard -> Queues -> Settings ->
-- "Expose Queues via PostgREST" - as unautomatable, and QueueStore called
-- pgmq through the `pgmq_public` schema that toggle exposes. The first hosted
-- deployment proved how that fails: the coach-worker deployed, answered every
-- scheduled wake-up with 202, and read zero jobs, because PostgREST replied
-- PGRST106 "Invalid schema: pgmq_public" inside a background task nothing was
-- watching. The queue sat at depth 1 with read_ct 0 while the attempt stayed
-- "analyzing" forever. Enqueueing never noticed, because the hosted enqueue
-- path is SQL inside submit_extraction_and_enqueue and never crosses PostgREST.
--
-- These three wrappers live in `public`, which PostgREST always exposes, so
-- the read path stops depending on project state no test in this repo can see.
--
-- SECURITY INVOKER, exactly like Supabase's own pgmq_public wrappers: pgmq's
-- functions are already granted to service_role, so a definer function would
-- add privilege without adding capability. `search_path = ''` with fully
-- qualified names, so resolution cannot be redirected by the caller.
--
-- `queue_read` returns scalar columns rather than `setof pgmq.message_record`
-- (what pgmq_public.read returns): the composite type lives in the unexposed
-- pgmq schema, and the point of this migration is to stop routing anything
-- through a schema PostgREST may not know about.

create function public.queue_send(queue_name text, message jsonb) returns bigint
language plpgsql
set search_path to ''
as $$
declare
  sent_id bigint;
begin
  select id into sent_id from pgmq.send(queue_name := queue_name, msg := message) as id;
  return sent_id;
end;
$$;

create function public.queue_read(queue_name text, visibility_seconds integer)
returns table(msg_id bigint, read_ct integer, enqueued_at timestamptz, message jsonb)
language plpgsql
set search_path to ''
as $$
begin
  -- qty 1: every worker in this repo processes one message per invocation.
  return query
  select read_result.msg_id, read_result.read_ct, read_result.enqueued_at, read_result.message
  from pgmq.read(queue_name := queue_name, vt := visibility_seconds, qty := 1, conditional := '{}'::jsonb) as read_result;
end;
$$;

create function public.queue_archive(queue_name text, message_id bigint) returns boolean
language plpgsql
set search_path to ''
as $$
begin
  return pgmq.archive(queue_name := queue_name, msg_id := message_id);
end;
$$;

-- Postgres grants EXECUTE to PUBLIC on every new function, and `public` is an
-- exposed schema, so without this revoke these would be callable by anon and
-- authenticated - i.e. any client holding the publishable key could read and
-- archive other people's coaching jobs. Only the service role runs workers.
revoke execute on function
  public.queue_send(text, jsonb),
  public.queue_read(text, integer),
  public.queue_archive(text, bigint)
from public, anon, authenticated;

grant execute on function
  public.queue_send(text, jsonb),
  public.queue_read(text, integer),
  public.queue_archive(text, bigint)
to service_role;
