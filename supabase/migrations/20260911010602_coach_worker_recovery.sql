-- Wake only when a queue message is visible; no empty-function polling bill.
create extension if not exists pg_cron;
create extension if not exists pg_net;

create function public.wake_coach_worker() returns bigint
language plpgsql security invoker set search_path = '' as $$
declare worker_url text; worker_secret text; request_id bigint;
begin
  if not exists(select 1 from pgmq.q_evaluate_jobs where vt <= now()) then return null; end if;
  select decrypted_secret into worker_url from vault.decrypted_secrets where name = 'coach_worker_url';
  select decrypted_secret into worker_secret from vault.decrypted_secrets where name = 'coach_worker_secret';
  if worker_url is null or worker_secret is null then raise exception 'Coach worker Vault configuration missing'; end if;
  select net.http_post(url := worker_url,
    headers := jsonb_build_object('Content-Type','application/json','Authorization','Bearer ' || worker_secret),
    body := '{}'::jsonb, timeout_milliseconds := 10000) into request_id;
  return request_id;
end $$;
-- Cron runs as the installing database administrator. API users and service
-- clients must never be able to read Vault secrets through this operation.
revoke execute on function public.wake_coach_worker() from public, anon, authenticated, service_role;
select cron.schedule('coach-worker-recovery', '10 seconds', 'select public.wake_coach_worker();');

-- Enable after installing function secrets and verifying the private endpoint.
select cron.alter_job((select jobid from cron.job where jobname='coach-worker-recovery'), active := false);
