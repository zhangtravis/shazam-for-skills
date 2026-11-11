-- Fail fast instead of queueing live API queries behind the ACCESS EXCLUSIVE
-- locks the two constraint changes below take; a stall rolls the migration back.
set local lock_timeout = '5s';

-- Server-side tracking. The phone uploads the full video; a Python tracker on
-- Modal writes a gzipped ClipTracks JSON to the private `tracks` bucket; api/
-- then stores an extraction pointing at it and enqueues coaching.
--
-- Additive and backwards compatible: every existing status/source value stays
-- valid, every new column is nullable, and submit_extraction_and_enqueue keeps
-- its (uuid, jsonb) signature because the deployed api/ keeps calling it with
-- the old payload until a later deploy. CREATE OR REPLACE (never DROP) keeps
-- that function's existing grants.

-- No `if exists` on the drops: a constraint name that differs on the hosted
-- project must fail (and roll back) rather than leave the old check rejecting
-- the new values beside the new one.
-- 'tracking' = the video is uploaded and the GPU tracker is working on it.
alter table public.video_clips drop constraint video_clips_processing_status_check;
alter table public.video_clips add constraint video_clips_processing_status_check
  check (processing_status in ('pending', 'processing', 'tracking', 'analyzing', 'complete', 'invalid', 'error'));
alter table public.video_clips add column if not exists tracking_started_at timestamptz;

alter table public.pose_extractions drop constraint pose_extractions_extraction_source_check;
alter table public.pose_extractions add constraint pose_extractions_extraction_source_check
  check (extraction_source is null or extraction_source in ('python', 'ios_ondevice', 'gpu_server'));
alter table public.pose_extractions
  add column if not exists tracks_path text,
  add column if not exists phase_seek_ms jsonb,
  add column if not exists tracker_version text,
  add column if not exists gpu_seconds real;

-- Private bucket, service role only. storage.objects has RLS enabled and this
-- migration adds NO policy for `tracks`, so anon/authenticated can neither
-- read nor write it; the tracker writes through a signed upload URL and api/
-- reads with the service key.
insert into storage.buckets (id, name, public) values ('tracks', 'tracks', false)
on conflict (id) do update set public = false;

-- 50 MB is the free-plan ceiling; the phone exports to at most 1080p to fit.
-- A no-op if the bucket does not exist yet (ensureBucket creates it unlimited).
update storage.buckets set file_size_limit = 52428800 where id = 'video-clips';

-- Latest prior definition: 20260910164840_hosted_attempt_durability.sql.
-- Only change: the four new columns, read from optional payload keys (null
-- when absent, which is exactly what the old payload looks like).
create or replace function public.submit_extraction_and_enqueue(owner_id uuid, payload jsonb) returns public.pose_extractions
language plpgsql security invoker set search_path = '' as $$
declare clip public.video_clips; extraction public.pose_extractions;
begin
  select * into clip from public.video_clips where id = (payload->>'clipId')::uuid and user_id = owner_id and role = 'attempt' for update;
  if not found then raise exception 'Attempt not found'; end if;
  if clip.processing_status in ('analyzing', 'complete') then
    select * into extraction from public.pose_extractions where clip_id = clip.id order by created_at desc limit 1;
    if found then return extraction; end if;
  end if;
  insert into public.pose_extractions(clip_id, fps, canonical_yaw_degrees, shooting_side, side_corrected, key_frames, features, landmarks, dtw_confidence, extraction_source, tracks_path, phase_seek_ms, tracker_version, gpu_seconds)
  values (clip.id, (payload->>'fps')::numeric, (payload->>'canonicalYawDegrees')::numeric, payload->>'shootingSide', coalesce((payload->>'sideCorrected')::boolean,false), payload->'keyFrames', payload->'features', payload->'landmarks', payload->'dtwConfidence', payload->>'extractionSource',
    payload->>'tracksPath', payload->'phaseSeekMs', payload->>'trackerVersion', (payload->>'gpuSeconds')::real) returning * into extraction;
  perform pgmq.send('evaluate_jobs', jsonb_build_object('clipId',clip.id,'extractionId',extraction.id,'skill',clip.skill));
  update public.video_clips set processing_status = 'analyzing', processing_error = null where id = clip.id;
  return extraction;
end $$;
