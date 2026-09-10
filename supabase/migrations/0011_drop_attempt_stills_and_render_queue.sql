-- Issue #44 removed the only reason either of these existed: the app now
-- draws its own skeleton overlays and uploads finished PNGs straight to
-- `rendered-frames`, so no raw attempt still is ever uploaded and no worker
-- renders one. See docs/decisions/0018-on-device-overlay-rendering.md, which
-- supersedes 0017's "nobody deletes raw stills" holding pattern - there are
-- no raw stills to not delete.
--
-- 0009 and 0010, which created these, are NOT edited: an applied migration is
-- never touched (CLAUDE.md).

drop policy if exists "read attempt stills for readable clips" on storage.objects;
drop function if exists public.can_read_attempt_still_path(text);

-- The attempt-stills bucket itself (and any remaining S3 objects in it) is
-- removed via the Storage API by scripts/dropAttemptStillsBucket.ts, not via
-- SQL. Supabase Storage's bytes live in S3; raw DELETE only removes Postgres
-- metadata and orphans the real files. The script enumerates and removes every
-- object, then calls deleteBucket through SupabaseStore.deleteBucketEntirely(),
-- mirroring the API-based pattern used for bucket creation (ensureBucket in
-- SupabaseStore.ts).

-- No producer (POST /v1/attempts/:id/submit is gone) and no consumer
-- (mocapWorker.ts is deleted). pgmq.drop_queue with an existence check to
-- ensure idempotency on re-run.
do $$
begin
  if to_regclass('pgmq.q_render_stills_jobs') is not null then
    perform pgmq.drop_queue('render_stills_jobs');
  end if;
end $$;
