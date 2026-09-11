import { describe, it, expect } from 'vitest';
import { HOSTING_MIGRATIONS, migrationTransaction } from '../hostingMigrations';

describe('targeted hosting migration deployment', () => {
  it('records history and SQL in the same serialized transaction', () => {
    const sql = migrationTransaction(HOSTING_MIGRATIONS[0], "select 'value';");
    expect(sql).toContain('pg_advisory_xact_lock');
    expect(sql).toContain('if not exists');
    expect(sql).toContain("execute 'select ''value'';'");
    expect(sql).toContain("array['select ''value'';']");
    expect(sql).toMatch(/^begin;[\s\S]*commit;\n$/);
  });
  it('does not apply the unrelated destructive pending migration', () => {
    expect(() => migrationTransaction('0011_drop_attempt_stills_and_render_queue.sql', 'drop table foo')).toThrow('Not a hosting migration');
  });
  it('deploys the queue wrappers the hosted worker reads through', () => {
    // Without this the worker deploys, wakes, and reads nothing: PostgREST
    // only exposes `pgmq_public` when a dashboard toggle is on.
    expect(HOSTING_MIGRATIONS).toContain('20260911034212_queue_access_via_public_schema.sql');
  });
});
