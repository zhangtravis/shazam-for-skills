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

  // The deployed API still calls submit_extraction_and_enqueue(uuid, jsonb)
  // until a later deploy, so the signature must survive and nothing may drop it.
  it('keeps the (uuid, jsonb) RPC signature and never drops a function', () => {
    expect(SQL).toMatch(/create or replace function public\.submit_extraction_and_enqueue\(owner_id uuid, payload jsonb\)/i);
    expect(SQL).not.toMatch(/drop\s+function/i);
  });

  it('reads the four new payload keys into the four new columns', () => {
    for (const key of ['tracksPath', 'phaseSeekMs', 'trackerVersion', 'gpuSeconds']) expect(SQL).toMatch(new RegExp(`payload->>?'${key}'`));
    for (const column of ['tracks_path', 'phase_seek_ms', 'tracker_version', 'gpu_seconds']) expect(SQL).toContain(column);
  });

  it('keeps every existing status and source value valid', () => {
    for (const v of ['pending', 'processing', 'analyzing', 'complete', 'invalid', 'error', 'tracking']) expect(SQL).toContain(`'${v}'`);
    for (const v of ['python', 'ios_ondevice', 'gpu_server']) expect(SQL).toContain(`'${v}'`);
  });

  it('creates the tracks bucket private with no client policies, and caps video-clips at 50 MB', () => {
    expect(SQL).toMatch(/'tracks'[\s\S]*false/);
    expect(SQL).not.toMatch(/create policy[^;]*tracks/i);
    expect(SQL).toContain('52428800');
  });
});
