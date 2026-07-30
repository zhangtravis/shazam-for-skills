/**
 * Behavioural probe for RLS state on the four core tables.
 *
 * 0001_schema.sql says "RLS is intentionally left disabled on these
 * tables"; issue #2 and STATE.md say RLS was enabled by hand on
 * 2026-07-29. No migration enables it, so the live database has drifted
 * from supabase/migrations/ and neither document can be trusted.
 *
 * PostgREST does not expose pg_catalog, so pg_class introspection is not
 * available from the client. Comparing anon row counts against service-key
 * row counts answers the operative question directly: can a client
 * actually read these tables?
 *
 * See docs/superpowers/specs/2026-07-29-rls-policies-design.md "Step 0".
 */
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { requireEnv } from './test/env';

const TABLES = [
  'video_clips',
  'pose_extractions',
  'reference_bands',
  'attempt_evaluations',
] as const;

async function countRows(
  client: SupabaseClient,
  table: string,
): Promise<string> {
  // head: true asks PostgREST for the count only, no row payload.
  const { count, error } = await client
    .from(table)
    .select('*', { count: 'exact', head: true });
  if (error) return `ERROR: ${error.message}`;
  return String(count ?? 0);
}

async function main(): Promise<void> {
  const url = requireEnv('SUPABASE_URL');
  const anon = createClient(url, requireEnv('SUPABASE_PUBLISHABLE_KEY'));
  const service = createClient(url, requireEnv('SUPABASE_SECRET_KEY'));

  console.log('table'.padEnd(22) + 'anon'.padEnd(18) + 'service');
  for (const table of TABLES) {
    const anonCount = await countRows(anon, table);
    const serviceCount = await countRows(service, table);
    console.log(table.padEnd(22) + anonCount.padEnd(18) + serviceCount);
  }

  console.log('\nHow to read this:');
  console.log('  anon 0, service > 0   -> RLS is ON with no policies. Issue #2 confirmed.');
  console.log('  anon == service > 0   -> RLS is OFF. 0001_schema.sql is right, the issue is wrong.');
  console.log('  anon ERROR            -> investigate before writing the migration.');
}

main().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
