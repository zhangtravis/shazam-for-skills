-- Service-only operations. Existing historical evaluation duplicates remain intact.
create table public.api_quota_windows (
  user_id uuid not null,
  action text not null check (action in ('attempt', 'submit')),
  window_start timestamptz not null,
  used integer not null check (used > 0),
  primary key (user_id, action)
);
alter table public.api_quota_windows enable row level security;
revoke all on public.api_quota_windows from public, anon, authenticated;
grant all on public.api_quota_windows to service_role;
create index video_clips_owner_skill_idx on public.video_clips(user_id, skill, created_at desc) where role = 'attempt';

create function public.consume_api_quota(owner_id uuid, quota_action text) returns boolean
language plpgsql security invoker set search_path = '' as $$
declare maximum integer; count_used integer;
begin
  maximum := case quota_action when 'attempt' then 20 when 'submit' then 60 else null end;
  if owner_id is null or maximum is null then raise exception 'Invalid quota input'; end if;
  insert into public.api_quota_windows as q values (owner_id, quota_action, date_trunc('hour', now()), 1)
  on conflict (user_id, action) do update set
    used = case when q.window_start < date_trunc('hour', now()) then 1 else q.used + 1 end,
    window_start = date_trunc('hour', now())
  where q.window_start < date_trunc('hour', now()) or q.used < maximum
  returning used into count_used;
  return count_used is not null;
end $$;

create function public.submit_extraction_and_enqueue(owner_id uuid, payload jsonb) returns public.pose_extractions
language plpgsql security invoker set search_path = '' as $$
declare clip public.video_clips; extraction public.pose_extractions;
begin
  select * into clip from public.video_clips where id = (payload->>'clipId')::uuid and user_id = owner_id and role = 'attempt' for update;
  if not found then raise exception 'Attempt not found'; end if;
  if clip.processing_status in ('analyzing', 'complete') then
    select * into extraction from public.pose_extractions where clip_id = clip.id order by created_at desc limit 1;
    if found then return extraction; end if;
  end if;
  insert into public.pose_extractions(clip_id, fps, canonical_yaw_degrees, shooting_side, side_corrected, key_frames, features, landmarks, dtw_confidence, extraction_source)
  values (clip.id, (payload->>'fps')::numeric, (payload->>'canonicalYawDegrees')::numeric, payload->>'shootingSide', coalesce((payload->>'sideCorrected')::boolean,false), payload->'keyFrames', payload->'features', payload->'landmarks', payload->'dtwConfidence', payload->>'extractionSource') returning * into extraction;
  perform pgmq.send('evaluate_jobs', jsonb_build_object('clipId',clip.id,'extractionId',extraction.id,'skill',clip.skill));
  update public.video_clips set processing_status = 'analyzing', processing_error = null where id = clip.id;
  return extraction;
end $$;

create function public.complete_attempt_evaluation(payload jsonb) returns public.attempt_evaluations
language plpgsql security invoker set search_path = '' as $$
declare result public.attempt_evaluations; clip public.video_clips; extraction_id uuid := (payload->>'poseExtractionId')::uuid;
begin
  -- Row locking serializes all current writers without requiring a unique index
  -- that would fail on the historical duplicates already present in production.
  perform 1 from public.pose_extractions where id = extraction_id for update;
  if not found then raise exception 'Extraction not found'; end if;
  select c.* into clip from public.video_clips c join public.pose_extractions p on p.clip_id = c.id where p.id = extraction_id;
  if clip.role <> 'attempt' or not exists(select 1 from public.reference_bands where id = (payload->>'referenceBandId')::uuid and skill = clip.skill) then raise exception 'Evaluation linkage mismatch'; end if;
  if payload->>'previousEvaluationId' is not null and not exists (
    select 1 from public.attempt_evaluations e join public.pose_extractions p on p.id=e.pose_extraction_id join public.video_clips c on c.id=p.clip_id
    where e.id=(payload->>'previousEvaluationId')::uuid and c.user_id is not distinct from clip.user_id and c.skill=clip.skill
  ) then raise exception 'Previous evaluation ownership mismatch'; end if;
  select * into result from public.attempt_evaluations where pose_extraction_id = extraction_id order by created_at desc limit 1;
  if not found then
    insert into public.attempt_evaluations(pose_extraction_id, reference_band_id, previous_evaluation_id, diffs, coach_output, feedback_text)
    values(extraction_id,(payload->>'referenceBandId')::uuid,(payload->>'previousEvaluationId')::uuid,payload->'diffs',payload->'coachOutput',payload->>'feedbackText') returning * into result;
  end if;
  update public.video_clips set processing_status='complete', processing_error=null where id=clip.id;
  return result;
end $$;
revoke execute on function public.consume_api_quota(uuid,text), public.submit_extraction_and_enqueue(uuid,jsonb), public.complete_attempt_evaluation(jsonb) from public, anon, authenticated;
grant execute on function public.consume_api_quota(uuid,text), public.submit_extraction_and_enqueue(uuid,jsonb), public.complete_attempt_evaluation(jsonb) to service_role;
