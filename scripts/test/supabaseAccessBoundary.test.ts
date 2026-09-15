/**
 * CLAUDE.md: all Supabase access goes through `SupabaseStore`/`QueueStore`.
 * That is also where the egress guards live (supabase-client/test/
 * egressGuards.test.ts), so a query written anywhere else is both a rule
 * break and an unguarded bill. This makes the rule mechanical.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '../..');
const trackedSource = execFileSync('git', ['ls-files', '*.ts', '*.tsx', '*.mjs', '*.js'], { cwd: root, encoding: 'utf8' })
  .split('\n')
  .filter((file) => file && !file.includes('node_modules/') && !file.includes('/dist/'));

/** Files that need a raw client on purpose: both exercise row-level security
 * from the publishable key's side, which the service-role store cannot. */
const RAW_CLIENT_ALLOWED = new Set(['scripts/auditRlsState.ts', 'scripts/test/rlsIsolation.test.ts']);

function importers(pattern: RegExp): string[] {
  return trackedSource.filter((file) => pattern.test(readFileSync(path.join(root, file), 'utf8')));
}

describe('Supabase access boundary', () => {
  it('only supabase-client creates Supabase clients', () => {
    const offenders = importers(/from ['"]@supabase\/supabase-js['"]/)
      .filter((file) => !file.startsWith('supabase-client/') && !RAW_CLIENT_ALLOWED.has(file));
    expect(offenders).toEqual([]);
  });

  // app/ talks only to api/, which holds the keys (CLAUDE.md § Stack facts).
  it('the app never imports a Supabase client or the store', () => {
    const offenders = importers(/from ['"](@supabase\/supabase-js|supabase-client)['"]/).filter((file) => file.startsWith('app/'));
    expect(offenders).toEqual([]);
  });
});
