import type { Phase } from 'pipeline';
import { SupabaseStore, VIDEO_CLIPS_BUCKET, RENDERED_FRAMES_BUCKET, renderedFramePath, type SkillId } from 'supabase-client';

const SIGNED_URL_TTL_SECONDS = 3600;
const PHASES: Phase[] = ['setup', 'dip', 'release', 'followThrough'];

/**
 * Signed-URL attachment for HTTP responses - same pattern
 * devtools/review/server.ts already uses (read there first if touching
 * this). Kept as its own small module here rather than folded into
 * SupabaseStore, which stays about raw DB/storage OPERATIONS, not response
 * shaping. Accepted duplication between the two call sites (api/ and
 * devtools/review) for now - same category as the browser-extraction
 * bootstrap duplicated across scripts/ - a real de-duplication pass across
 * all of api/, devtools/review, and scripts/ is a reasonable later cleanup,
 * not part of this build.
 */

/** A still 404s for an undetected key frame or a pre-rendering extraction -
 * expected and common, not a server error. */
export async function trySignedUrl(store: SupabaseStore, bucket: string, objectPath: string): Promise<string | null> {
  try {
    return await store.createSignedUrl(bucket, objectPath, SIGNED_URL_TTL_SECONDS);
  } catch {
    return null;
  }
}

export async function stillUrlsFor(store: SupabaseStore, skill: SkillId, extractionId: string): Promise<Partial<Record<Phase, string | null>>> {
  const entries = await Promise.all(
    PHASES.map(async (phase) => [phase, await trySignedUrl(store, RENDERED_FRAMES_BUCKET, renderedFramePath(skill, extractionId, phase))] as const),
  );
  return Object.fromEntries(entries);
}

export async function videoUrlFor(store: SupabaseStore, storagePath: string): Promise<string | null> {
  return trySignedUrl(store, VIDEO_CLIPS_BUCKET, storagePath);
}
