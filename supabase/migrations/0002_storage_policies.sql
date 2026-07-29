-- storage.objects ships RLS-enabled with zero policies by default, even
-- though RLS is disabled on this project's own tables (0001_schema.sql) -
-- every bucket needs its own explicit policy or the anon key gets "Object
-- not found" against a real, service-key-visible object.
--
-- Two buckets, both private (signed URL or the service key required):
--
--   video-clips/<skill>/<role>/<filename>
--     role is 'reference' or 'attempt' (matches video_clips.role) - e.g.
--     video-clips/basketball-free-throw/reference/free-throw-back.mp4
--     video-clips/basketball-free-throw/attempt/2026-08-01T12-00-00Z.mov
--
--   rendered-frames/<skill>/<pose_extraction_id>/<phase>.png
--     cached skeleton-overlay stills, regenerable from pose_extractions at
--     any time - see supabase-client/src/paths.ts, the only code that
--     builds these paths.
--
-- `drop policy if exists` + `create policy` (rather than `create policy if
-- not exists`, which Postgres doesn't support) keeps this safe to re-run.

drop policy if exists "anon can read video clips" on storage.objects;
create policy "anon can read video clips"
  on storage.objects
  for select
  to anon, authenticated
  using (bucket_id = 'video-clips');

-- Only the attempt/ prefix is anon-writable - reference clips are curated
-- and uploaded by server-side tooling with the service-role key only.
drop policy if exists "anon can upload attempt clips" on storage.objects;
create policy "anon can upload attempt clips"
  on storage.objects
  for insert
  to anon, authenticated
  with check (bucket_id = 'video-clips' and (storage.foldername(name))[2] = 'attempt');

drop policy if exists "anon can read rendered frames" on storage.objects;
create policy "anon can read rendered frames"
  on storage.objects
  for select
  to anon, authenticated
  using (bucket_id = 'rendered-frames');
