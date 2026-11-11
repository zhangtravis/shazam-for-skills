import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { HOSTING_MIGRATIONS } from '../hostingMigrations';

const NAME = '20261112120000_server_tracking.sql';
const SQL = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'supabase', 'migrations', NAME),
  'utf8',
);

describe('server tracking migration', () => {
  it('is on the hosting allowlist', () => {
    expect(HOSTING_MIGRATIONS).toContain(NAME);
  });

  // Behavior (payload keys, constraints, bucket) is asserted by the executable
  // replay in supabase-client/test/hostedMigration.sql; this file keeps only
  // what a replay cannot see.
  it('never drops a function and keeps the (uuid, jsonb) signature', () => {
    expect(SQL).toMatch(/create or replace function public\.submit_extraction_and_enqueue\(owner_id uuid, payload jsonb\)/i);
    expect(SQL).not.toMatch(/drop\s+function/i);
  });

  it('fails fast on locks and does not hide a constraint-name mismatch', () => {
    expect(SQL).toMatch(/^set local lock_timeout = '5s';/m);
    expect(SQL).not.toMatch(/drop constraint if exists/i);
  });

  it('adds no client policy for the tracks bucket', () => {
    expect(SQL).not.toMatch(/create policy[^;]*tracks/i);
  });
});
