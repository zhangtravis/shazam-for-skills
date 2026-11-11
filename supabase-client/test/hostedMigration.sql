-- Run only against a fresh disposable PostgreSQL database. pgmq is a transactional test double here.
\set ON_ERROR_STOP on
create role anon; create role authenticated; create role service_role;
create schema pgmq;
create table pgmq.messages(payload jsonb);
-- Parameter names match real pgmq: public.queue_send calls it with named arguments.
create function pgmq.send(queue_name text, msg jsonb) returns bigint language sql as $$ insert into pgmq.messages values(msg) returning 1::bigint $$;
\ir ../../supabase/migrations/0001_schema.sql
\ir ../../supabase/migrations/0005_attempt_processing_status.sql
alter table pose_extractions add column extraction_source text;
\ir ../../supabase/migrations/20260910164840_hosted_attempt_durability.sql
DO $$
declare owner uuid := gen_random_uuid(); clip uuid; extraction public.pose_extractions; same public.pose_extractions; evaluation public.attempt_evaluations; band uuid; payload jsonb; i integer;
begin
  for i in 1..20 loop if not consume_api_quota(owner,'attempt') then raise exception 'quota prematurely denied'; end if; end loop;
  if consume_api_quota(owner,'attempt') then raise exception 'quota exceeded'; end if;
  insert into video_clips(skill,role,storage_path,user_id,processing_status) values('test','attempt','path',owner,'pending') returning id into clip;
  payload := jsonb_build_object('clipId',clip,'fps',30,'canonicalYawDegrees',0,'shootingSide','right','keyFrames','{}'::jsonb,'features','{}'::jsonb,'landmarks','[]'::jsonb);
  extraction := submit_extraction_and_enqueue(owner,payload);
  same := submit_extraction_and_enqueue(owner,payload);
  if extraction.id <> same.id or (select count(*) from pgmq.messages) <> 1 then raise exception 'submission duplicated'; end if;
  insert into reference_bands(skill,metrics,source_extraction_ids) values('test','{}','{}') returning id into band;
  payload := jsonb_build_object('poseExtractionId',extraction.id,'referenceBandId',band,'diffs','{}'::jsonb,'coachOutput','{}'::jsonb,'feedbackText','test');
  evaluation := complete_attempt_evaluation(payload);
  evaluation := complete_attempt_evaluation(payload);
  if (select count(*) from attempt_evaluations) <> 1 then raise exception 'evaluation duplicated'; end if;
  if (select processing_status from video_clips where id=clip) <> 'complete' then raise exception 'not complete'; end if;
  if has_function_privilege('anon','public.consume_api_quota(uuid,text)','EXECUTE') then raise exception 'anon quota privilege'; end if;
end $$;

-- Server tracking migration (20261112120000), replayed on top of the schema
-- above. The hosted project already has the 0009 extraction_source check and
-- a storage.buckets table; the stubs below stand in for them.
create schema storage;
create table storage.buckets(id text primary key, name text not null, public boolean default false, file_size_limit bigint);
insert into storage.buckets(id, name, public) values ('video-clips', 'video-clips', false);
alter table pose_extractions add constraint pose_extractions_extraction_source_check
  check (extraction_source is null or extraction_source in ('python', 'ios_ondevice'));
delete from pgmq.messages;
\ir ../../supabase/migrations/20261112120000_server_tracking.sql
DO $$
declare owner uuid := gen_random_uuid(); clip uuid; legacy public.pose_extractions; again public.pose_extractions; fresh public.pose_extractions; payload jsonb;
begin
  insert into video_clips(skill,role,storage_path,user_id,processing_status) values('test','attempt','legacy',owner,'tracking') returning id into clip;
  -- The payload the deployed API still sends: none of the four new keys.
  payload := jsonb_build_object('clipId',clip,'fps',30,'canonicalYawDegrees',0,'shootingSide','right','keyFrames','{}'::jsonb,'features','{}'::jsonb,'landmarks','[]'::jsonb);
  legacy := submit_extraction_and_enqueue(owner,payload);
  again := submit_extraction_and_enqueue(owner,payload);
  if legacy.id is distinct from again.id then raise exception 'legacy payload not idempotent'; end if;
  if (select count(*) from pose_extractions where clip_id = clip) <> 1 then raise exception 'legacy payload inserted % extractions', (select count(*) from pose_extractions where clip_id = clip); end if;
  if (select count(*) from pgmq.messages) <> 1 then raise exception 'legacy payload sent % evaluate jobs', (select count(*) from pgmq.messages); end if;
  if legacy.tracks_path is not null or legacy.phase_seek_ms is not null or legacy.tracker_version is not null or legacy.gpu_seconds is not null then raise exception 'legacy payload left new columns non-null'; end if;

  insert into video_clips(skill,role,storage_path,user_id,processing_status) values('test','attempt','server',owner,'tracking') returning id into clip;
  payload := jsonb_build_object('clipId',clip,'fps',30,'canonicalYawDegrees',0,'shootingSide','right','keyFrames','{}'::jsonb,'features','{}'::jsonb,'landmarks','[]'::jsonb,
    'extractionSource','gpu_server','tracksPath','test/x.tracks.json.gz','phaseSeekMs','{"release":1200}'::jsonb,'trackerVersion','tracker-1','gpuSeconds',3.5);
  fresh := submit_extraction_and_enqueue(owner,payload);
  -- IS DISTINCT FROM, not <>: a NULL column must fail this, not silently pass.
  if fresh.tracks_path is distinct from 'test/x.tracks.json.gz' or fresh.phase_seek_ms->>'release' is distinct from '1200' or fresh.tracker_version is distinct from 'tracker-1' or fresh.gpu_seconds is distinct from 3.5 or fresh.extraction_source is distinct from 'gpu_server' then raise exception 'new payload not stored'; end if;

  -- New values accepted, old values kept, junk still rejected.
  update video_clips set processing_status = 'tracking' where id = clip;
  update video_clips set processing_status = 'pending' where id = clip;
  update pose_extractions set extraction_source = 'python' where id = fresh.id;
  update pose_extractions set extraction_source = 'ios_ondevice' where id = fresh.id;
  begin update video_clips set processing_status = 'bogus' where id = clip; raise exception 'bogus status accepted'; exception when check_violation then null; end;
  begin update pose_extractions set extraction_source = 'bogus' where id = fresh.id; raise exception 'bogus source accepted'; exception when check_violation then null; end;

  if (select public from storage.buckets where id = 'tracks') is distinct from false then raise exception 'tracks bucket missing or public'; end if;
  if (select file_size_limit from storage.buckets where id = 'video-clips') is distinct from 52428800 then raise exception 'video-clips limit not set'; end if;
  if not has_function_privilege('service_role','public.submit_extraction_and_enqueue(uuid,jsonb)','EXECUTE')
     or has_function_privilege('anon','public.submit_extraction_and_enqueue(uuid,jsonb)','EXECUTE') then raise exception 'rpc grants changed'; end if;
end $$;
