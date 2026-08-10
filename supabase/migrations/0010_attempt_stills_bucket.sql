-- New bucket for the raw (un-annotated) per-phase stills the app extracts
-- on-device, so an attempt's full video never has to reach Supabase at all
-- (see docs/decisions/0015-on-device-ios-extraction.md's "on-device overlay
-- rendering" follow-up). Both mocapWorker.ts (base skeleton pass) and
-- coachWorker.ts (flaw-callout pass) download from this bucket
-- independently, the same "two independently scalable processes, no shared
-- local state" pattern the video-based flow already used.
--
-- Bucket itself self-creates via SupabaseStore.ensureBucket (same as
-- rendered-frames) - this migration only adds the RLS SELECT policy.
--
--   attempt-stills/<skill>/<clip_id>/<phase>.jpg
--     segment 2 is a video_clips primary key, NOT a pose_extractions one
--     (rendered-frames' equivalent policy checks the latter) - these are
--     uploaded by the app BEFORE a pose_extractions row exists for the
--     attempt, so the visibility rule has to key off the clip itself.

create or replace function public.can_read_attempt_still_path(object_path text)
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select case
    when (storage.foldername(object_path))[2] ~
         '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
    then public.can_read_clip(((storage.foldername(object_path))[2])::uuid)
    else false
  end;
$$;

revoke all on function public.can_read_attempt_still_path(text) from public;
grant execute on function public.can_read_attempt_still_path(text) to authenticated;

create policy "read attempt stills for readable clips"
  on storage.objects
  for select
  to authenticated
  using (bucket_id = 'attempt-stills' and public.can_read_attempt_still_path(name));

-- No insert/update/delete policy, same reasoning as 0004's storage section:
-- the app uploads via a signed upload URL (authorized by its signature, not
-- RLS) and both workers use the service-role key, which carries BYPASSRLS.
