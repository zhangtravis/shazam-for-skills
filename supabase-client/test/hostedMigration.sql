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
