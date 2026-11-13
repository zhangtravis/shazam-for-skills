import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { HOSTING_MIGRATIONS } from '../hostingMigrations';

const NAME = '20261113120000_tracking_progress.sql';
const SQL = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'supabase', 'migrations', NAME),
  'utf8',
);
const statements = SQL.split('\n').filter((line) => !line.trim().startsWith('--')).join('\n')
  .split(';').map((statement) => statement.trim()).filter(Boolean);

describe('tracking progress migration', () => {
  it('is on the hosting allowlist, after the server tracking migration it extends', () => {
    expect(HOSTING_MIGRATIONS).toContain(NAME);
    expect(HOSTING_MIGRATIONS.indexOf(NAME)).toBeGreaterThan(HOSTING_MIGRATIONS.indexOf('20261112120000_server_tracking.sql'));
  });

  // The deployed api must keep working between this migration and its own deploy.
  it('only adds one nullable column, failing fast on locks', () => {
    expect(statements).toEqual([
      "set local lock_timeout = '5s'",
      'alter table public.video_clips add column if not exists tracking_progress jsonb',
    ]);
  });
});
