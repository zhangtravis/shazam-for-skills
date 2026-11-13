import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Every timestamped migration in supabase/migrations must be listed here, in
// order. This is an allowlist, not a directory scan, so a migration absent
// from it is skipped in SILENCE - which is how
// 20260917120000_classify_quota_action_check.sql came to be written, committed
// and then not applied on 2026-09-17. `scripts/test/hostingMigrations.test.ts`
// fails when the two disagree. The `000N_` migrations predate this script and
// are deliberately not listed.
export const HOSTING_MIGRATIONS = [
  '20260910164840_hosted_attempt_durability.sql',
  '20260911010602_coach_worker_recovery.sql',
  '20260911034212_queue_access_via_public_schema.sql',
  '20260914120000_storage_object_versions.sql',
  '20260915120000_purge_cron_run_details.sql',
  '20260916120000_classify_quota.sql',
  '20260917120000_classify_quota_action_check.sql',
  '20261112120000_server_tracking.sql',
  '20261113120000_tracking_progress.sql',
] as const;

export function migrationTransaction(filename: string, sql: string): string {
  if (!(HOSTING_MIGRATIONS as readonly string[]).includes(filename)) throw new Error('Not a hosting migration');
  const [version, ...parts] = filename.replace(/\.sql$/, '').split('_');
  const literal = `'${sql.replace(/'/g, "''")}'`;
  // Serialize concurrent deploy commands. Each migration and its history row
  // commit together; the pre-existing unused migration 0011 is untouched.
  return `begin;\nselect pg_advisory_xact_lock(20260910);\ndo $hosting$\nbegin\n` +
    `if not exists(select 1 from supabase_migrations.schema_migrations where version = '${version}') then\n` +
    `execute ${literal};\ninsert into supabase_migrations.schema_migrations(version,name,statements) ` +
    `values('${version}','${parts.join('_')}',array[${literal}]);\nend if;\nend $hosting$;\ncommit;\n`;
}

async function main(): Promise<void> {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  if (!process.argv.includes('--apply')) {
    console.log('Preview only. Applies only these migrations to the linked Supabase project:');
    for (const name of HOSTING_MIGRATIONS) console.log(name);
    console.log('Run with --apply after reviewing the SQL and verifying supabase/.temp/project-ref.');
    return;
  }
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'hosting-migrations-'));
  try {
    for (const filename of HOSTING_MIGRATIONS) {
      const sql = await fs.readFile(path.join(root, 'supabase/migrations', filename), 'utf8');
      const file = path.join(directory, filename);
      await fs.writeFile(file, migrationTransaction(filename, sql), { mode: 0o600 });
      execFileSync('supabase', ['db', 'query', '--linked', '--file', file], { cwd: root, stdio: 'inherit' });
    }
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error); process.exitCode = 1; });
}
