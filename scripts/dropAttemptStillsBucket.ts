/**
 * **NEEDS-HUMAN STEP - IRREVERSIBLE**
 *
 * Removes the `attempt-stills` storage bucket and all its contents via the
 * Storage API. This is the companion to migration 0011
 * (drop_attempt_stills_and_render_queue.sql), which removes only the
 * Postgres metadata rows - the actual S3 files live in Supabase Storage's
 * backend and require an explicit enumeration and removal of every object,
 * then a `deleteBucket()` call via the Storage API to remove them.
 *
 * Run ALONGSIDE or AFTER migration 0011, never before. Once this runs, the
 * bucket and all its files are gone forever - Supabase Storage deletion is
 * atomic and cannot be rolled back.
 *
 * See docs/decisions/0018-on-device-overlay-rendering.md for context: the app
 * now draws skeleton overlays on-device and uploads finished PNGs to
 * `rendered-frames`, so no raw stills are ever created or stored in
 * `attempt-stills` anymore.
 */
import 'dotenv/config';
import { SupabaseStore } from 'supabase-client';

async function main(): Promise<void> {
  const store = new SupabaseStore('service');

  console.log('Emptying and deleting the attempt-stills bucket...');
  try {
    await store.deleteBucketEntirely('attempt-stills');
    console.log('✓ attempt-stills bucket deleted successfully');
  } catch (e) {
    console.error(`✗ Failed to delete attempt-stills: ${e instanceof Error ? e.message : String(e)}`);
    throw e;
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

export { main };
