import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { migrationTransaction, HOSTING_MIGRATIONS } from './hostingMigrations.ts';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bin=process.env.PG_BIN ? process.env.PG_BIN.replace(/\/$/, '')+'/' : '';
let started=false;
import os from 'node:os';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'shazam-hosting-sql-'));
const run=(cmd,args)=>execFileSync(bin+cmd,args,{cwd:root,stdio:['ignore','pipe','pipe']});
try {
 run('initdb',['-D',dir+'/data','-A','trust','--locale=C','--encoding=UTF8']);
 run('pg_ctl',['-D',dir+'/data','-l',dir+'/postgres.log','-o',`-k ${dir} -p 55441 -h ''`,'start']); started=true;
 run('psql',['-h',dir,'-p','55441','-d','postgres','-f','supabase-client/test/hostedMigration.sql']);
 const scheduler=fs.readFileSync(path.join(root,'supabase/migrations/20260911010602_coach_worker_recovery.sql'),'utf8').replace(/^create extension.*;$/gm,'');
 const stubs=`create schema cron; create schema vault; create schema net;
 create table pgmq.q_evaluate_jobs(vt timestamptz);
 create table vault.decrypted_secrets(name text,decrypted_secret text);
 create table net.calls(url text,headers jsonb);
 create function net.http_post(url text,headers jsonb,body jsonb,timeout_milliseconds integer) returns bigint language sql as $$insert into net.calls values(url,headers) returning 1::bigint$$;
 create table cron.job(jobid bigint,jobname text,active boolean);
 create function cron.schedule(text,text,text) returns bigint language sql as $$insert into cron.job values(1,$1,true) returning jobid$$;
 create function cron.alter_job(bigint,active boolean) returns void language sql as $$update cron.job set active=$2 where jobid=$1$$;
 `;
 const assertions=`do $$ begin
 if (select active from cron.job where jobname='coach-worker-recovery') then raise exception 'schedule activated before configuration'; end if;
 perform public.wake_coach_worker();
 if exists(select 1 from net.calls) then raise exception 'empty queue invoked worker'; end if;
 insert into pgmq.q_evaluate_jobs values(now());
 begin perform public.wake_coach_worker(); raise exception 'missing credentials did not fail'; exception when raise_exception then if sqlerrm <> 'Coach worker Vault configuration missing' then raise; end if; end;
 insert into vault.decrypted_secrets values('coach_worker_url','https://example.test/worker'),('coach_worker_secret','private-token');
 perform public.wake_coach_worker();
 if not exists(select 1 from net.calls where headers->>'Authorization'='Bearer private-token') then raise exception 'private authorization missing'; end if;
 if has_function_privilege('anon','public.wake_coach_worker()','EXECUTE') then raise exception 'anon can read worker secret'; end if;
 end $$;`;
 fs.writeFileSync(dir+'/scheduler.sql',stubs+scheduler+assertions);
 run('psql',['-h',dir,'-p','55441','-d','postgres','-v','ON_ERROR_STOP=1','-f',dir+'/scheduler.sql']);
 // The queue wrappers. pgmq itself is a double here, as everywhere in this
 // file; what is real is the privilege set, which is the part that decides
 // whether any holder of the publishable key can drain other people's jobs.
 // pgmq.send's double is already defined in hostedMigration.sql, returning
 // bigint rather than pgmq's setof - queue_send reads one id either way.
 const queueStubs=`create function pgmq.read(queue_name text,vt integer,qty integer,conditional jsonb) returns table(msg_id bigint,read_ct integer,enqueued_at timestamptz,message jsonb) language sql as $$select 42::bigint,1,now(),'{"clipId":"c1"}'::jsonb$$;
 create function pgmq.archive(queue_name text,msg_id bigint) returns boolean language sql as $$select true$$;
 `;
 const queueAssertions=`do $$ begin
 if (select msg_id from public.queue_read('evaluate_jobs',120)) <> 42 then raise exception 'queue_read did not return the message'; end if;
 if public.queue_send('evaluate_jobs','{}'::jsonb) <> 1 then raise exception 'queue_send did not return the message id'; end if;
 if not public.queue_archive('evaluate_jobs',42) then raise exception 'queue_archive did not archive'; end if;
 if has_function_privilege('anon','public.queue_read(text,integer)','EXECUTE') then raise exception 'anon can read the job queue'; end if;
 if has_function_privilege('authenticated','public.queue_archive(text,bigint)','EXECUTE') then raise exception 'authenticated can archive jobs'; end if;
 if not has_function_privilege('service_role','public.queue_send(text,jsonb)','EXECUTE') then raise exception 'service_role cannot enqueue'; end if;
 end $$;`;
 fs.writeFileSync(dir+'/queues.sql',queueStubs+fs.readFileSync(path.join(root,'supabase/migrations/20260911034212_queue_access_via_public_schema.sql'),'utf8')+queueAssertions);
 run('psql',['-h',dir,'-p','55441','-d','postgres','-v','ON_ERROR_STOP=1','-f',dir+'/queues.sql']);
 const storageStubs=`create schema if not exists storage; create table storage.objects(bucket_id text, name text, updated_at timestamptz);
 insert into storage.objects values ('rendered-frames','golf/e1/top.jpg','2026-09-14 10:00:00.123456+00'),('rendered-frames','golf/e1/impact.jpg','2026-09-14 10:00:05+00'),('video-clips','golf/e1/top.jpg','2026-09-01 00:00:00+00');`;
 const storageAssertions=`do $$ declare v text; n int; begin
 select count(*) into n from public.storage_object_versions('rendered-frames', array['golf/e1/top.jpg','golf/e1/missing.jpg']);
 if n<>1 then raise exception 'storage_object_versions returned % rows, expected only the existing object in that bucket', n; end if;
 select version into v from public.storage_object_versions('rendered-frames', array['golf/e1/top.jpg']);
 if v<>'1789380000123456' then raise exception 'storage_object_versions lost sub-second precision: %', v; end if;
 update storage.objects set updated_at=updated_at+interval '15 seconds' where name='golf/e1/top.jpg' and bucket_id='rendered-frames';
 if (select version from public.storage_object_versions('rendered-frames', array['golf/e1/top.jpg']))=v then raise exception 'rewriting an object did not change its version'; end if;
 if has_function_privilege('anon','public.storage_object_versions(text,text[])','EXECUTE') then raise exception 'anon can list storage object versions'; end if;
 if has_function_privilege('authenticated','public.storage_object_versions(text,text[])','EXECUTE') then raise exception 'authenticated can list storage object versions'; end if;
 if not has_function_privilege('service_role','public.storage_object_versions(text,text[])','EXECUTE') then raise exception 'service_role cannot read storage object versions'; end if;
 end $$;`;
 fs.writeFileSync(dir+'/storage.sql',storageStubs+fs.readFileSync(path.join(root,'supabase/migrations/20260914120000_storage_object_versions.sql'),'utf8')+storageAssertions);
 run('psql',['-h',dir,'-p','55441','-d','postgres','-v','ON_ERROR_STOP=1','-f',dir+'/storage.sql']);
 const transaction=migrationTransaction(HOSTING_MIGRATIONS[0], 'create table deployment_probe(value integer); insert into deployment_probe values(1);');
 fs.writeFileSync(dir+'/transaction.sql', 'create schema supabase_migrations; create table supabase_migrations.schema_migrations(version text primary key,name text,statements text[]);'+transaction+transaction+"do $$begin if (select count(*) from deployment_probe)<>1 then raise exception 'migration replayed'; end if; end $$;");
 run('psql',['-h',dir,'-p','55441','-d','postgres','-v','ON_ERROR_STOP=1','-f',dir+'/transaction.sql']);
 console.log('PASS: durable submission/completion, quotas, SQL privileges, empty queue, missing credentials, private scheduled wake-up, disabled initial schedule, public queue wrappers restricted to service_role.');
} catch(error) { console.error(error.stderr?.toString() || error); process.exitCode=1; }
finally {
 if(started) { try {run('pg_ctl',['-D',dir+'/data','stop','-m','fast']);} catch(error) {console.error('Failed to stop disposable database',error);process.exitCode=1;} }
 if(!process.exitCode)fs.rmSync(dir,{recursive:true,force:true});
}
