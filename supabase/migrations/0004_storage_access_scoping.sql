-- Scopes storage access to the owning user. Issue #3.
--
-- SUPERSEDES all three policies created by 0002_storage_policies.sql. That
-- file granted `to anon, authenticated` a blanket SELECT on both buckets and
-- an INSERT anywhere under the attempt/ prefix, so 0003's row-level scoping
-- hid the video_clips row while leaving the video itself downloadable by any
-- signed-in user. 0002 is deliberately NOT edited - CLAUDE.md forbids editing
-- an applied migration.
--
-- Design: docs/superpowers/specs/2026-07-30-storage-access-scoping-design.md
--
-- A storage.objects policy can only match on bucket_id, name, and owner.
-- `owner` is unusable here: uploads arrive by signed URL or the service key,
-- so it never carries the end user's identity. And paths.ts builds
-- <skill>/<role>/<filename> with no user segment. What both buckets DO carry
-- is a database key:
--
--   video-clips/<skill>/<role>/<filename>
--     the whole path is video_clips.storage_path
--
--   rendered-frames/<skill>/<pose_extraction_id>/<phase>.png
--     segment 2 is a pose_extractions primary key
--
-- So each policy resolves the object back to its owning row and delegates to
-- 0003's can_read_clip. The reference-vs-owner rule is authored once; a
-- future change to who may read a clip moves storage visibility with it.

-- ---------------------------------------------------------------- helpers
--
-- Same four properties as 0003's helpers, for the same reasons documented
-- there: security definer (so a storage policy is not coupled to video_clips'
-- own table policy), stable (evaluated once per statement), a pinned
-- search_path (a definer function without one is a privilege-escalation
-- hole), and execute granted only to authenticated.

create or replace function public.can_read_clip_path(object_path text)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select exists (
    select 1
    from video_clips c
    where c.storage_path = object_path
      and public.can_read_clip(c.id)
  );
$$;

revoke all on function public.can_read_clip_path(text) from public;
grant execute on function public.can_read_clip_path(text) to authenticated;

-- The `case` is load-bearing, not style. A bare cast of segment 2 raises
-- 22P02 on any object whose name is not <skill>/<uuid>/<phase>.png, and that
-- error would propagate out of the policy and fail the caller's entire query
-- rather than simply denying one object. A regex guard in the `where` clause
-- would not be enough - Postgres does not guarantee where-clause evaluation
-- order, while `case` is guaranteed to evaluate only the matching branch.
create or replace function public.can_read_frame_path(object_path text)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select case
    when (storage.foldername(object_path))[2] ~
         '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
    then exists (
      select 1
      from pose_extractions e
      where e.id = ((storage.foldername(object_path))[2])::uuid
        and public.can_read_clip(e.clip_id)
    )
    else false
  end;
$$;

revoke all on function public.can_read_frame_path(text) from public;
grant execute on function public.can_read_frame_path(text) to authenticated;

-- can_read_clip_path looks up by storage_path once per candidate object row,
-- and 0001_schema.sql indexes only (skill, label) and (skill, role).
--
-- Non-unique deliberately: nothing enforces one video_clips row per
-- storage_path today, so a unique index could fail against live data.
create index if not exists video_clips_storage_path_idx on video_clips(storage_path);

-- ---------------------------------------------------------------- read policies
--
-- `drop policy if exists` + `create policy` keeps this file re-runnable;
-- Postgres has no `create policy if not exists`. Same pattern as 0002 and
-- 0003. The drop targets 0002's exact policy names.
--
-- `to authenticated` rather than 0002's `to anon, authenticated`: anon has no
-- auth.uid() and so would read nothing regardless, and 0003 already scoped
-- every table policy the same way. Signed URLs are authorized by their
-- signature rather than by RLS, so the v2 download flow is unaffected.

drop policy if exists "anon can read video clips" on storage.objects;
create policy "read reference or own video clips"
  on storage.objects
  for select
  to authenticated
  using (bucket_id = 'video-clips' and public.can_read_clip_path(name));

drop policy if exists "anon can read rendered frames" on storage.objects;
create policy "read frames for readable extractions"
  on storage.objects
  for select
  to authenticated
  using (bucket_id = 'rendered-frames' and public.can_read_frame_path(name));

-- ---------------------------------------------------------------- writes
--
-- A drop with no replacement, which will look like an omission unless the
-- reason is written down: under RLS an absent policy denies, so client writes
-- become impossible by construction rather than by a convention someone has
-- to remember. This is 0003's exact stance on the four tables, now extended
-- from rows to objects - after this migration, every write in the system, to
-- a row or to an object, goes through the service key.
--
-- Uploads still work. The API mints a signed upload URL on the service key
-- (docs/design/README.md step 2) and the phone PUTs straight to Storage
-- (step 3); a signed URL is authorized by its signature, not by RLS.
-- scripts/'s existing uploadObject calls are unaffected for the same reason
-- 0003 did not disturb them: the service-role key carries BYPASSRLS.
--
-- No update or delete policy is created here either, for the same reason.
-- Measured before this migration: an upsert over an EXISTING object was
-- already denied, because Supabase treats it as an UPDATE on storage.objects
-- and 0002 defined no UPDATE policy. The reachable hole was creating a NEW
-- object at an arbitrary attempt/ path, which the drop below closes.

drop policy if exists "anon can upload attempt clips" on storage.objects;
