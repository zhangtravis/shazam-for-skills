import { describe, it, expect } from 'vitest';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOSTING_MIGRATIONS } from '../hostingMigrations';

/**
 * `HOSTING_MIGRATIONS` is an allowlist, and `applyMigration` throws on
 * anything absent from it - so a migration nobody adds to the list is not
 * applied and says nothing about it. That happened on 2026-09-17: the
 * constraint fix for the `classify` quota was written, committed, and then
 * silently skipped by `--apply`, leaving production still returning 503 on
 * every skill detection.
 *
 * The `000N_` migrations predate this script and are applied another way, so
 * only the timestamped ones are checked.
 */
const MIGRATIONS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'supabase', 'migrations');
const TIMESTAMPED = /^\d{14}_.*\.sql$/;

describe('HOSTING_MIGRATIONS', () => {
  it('lists every timestamped migration on disk', () => {
    const onDisk = readdirSync(MIGRATIONS).filter((name) => TIMESTAMPED.test(name)).sort();
    expect([...HOSTING_MIGRATIONS].sort()).toEqual(onDisk);
  });

  it('is in apply order, which is filename order', () => {
    expect([...HOSTING_MIGRATIONS]).toEqual([...HOSTING_MIGRATIONS].sort());
  });
});
