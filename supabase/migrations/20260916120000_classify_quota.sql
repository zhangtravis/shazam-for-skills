-- Meter skill detection the way attempts and submissions are metered.
--
-- POST /v1/clip-classification is the first route that spends a Claude call
-- without first creating a row: an athlete can fire it by picking a clip, and
-- an unmetered account could fire it in a loop. It gets its own action rather
-- than sharing 'attempt' because detection legitimately runs BEFORE an
-- attempt exists, and charging both would halve a real athlete's allowance.
--
-- 40/hour: detection runs once per clip the athlete chooses to analyse, and
-- 'attempt' is already capped at 20/hour, so this cannot be the binding limit
-- for honest use even with a retake or two per clip.
--
-- Only the case expression changes. `create or replace` keeps the function's
-- existing privileges (revoked from public/anon/authenticated, granted to
-- service_role in 20260910164840), so the grants are deliberately not
-- restated here - restating them would be the only way to get them wrong.
create or replace function public.consume_api_quota(owner_id uuid, quota_action text) returns boolean
language plpgsql security invoker set search_path = '' as $$
declare maximum integer; count_used integer;
begin
  maximum := case quota_action when 'attempt' then 20 when 'submit' then 60 when 'classify' then 40 else null end;
  if owner_id is null or maximum is null then raise exception 'Invalid quota input'; end if;
  insert into public.api_quota_windows as q values (owner_id, quota_action, date_trunc('hour', now()), 1)
  on conflict (user_id, action) do update set
    used = case when q.window_start < date_trunc('hour', now()) then 1 else q.used + 1 end,
    window_start = date_trunc('hour', now())
  where q.window_start < date_trunc('hour', now()) or q.used < maximum
  returning used into count_used;
  return count_used is not null;
end $$;
