import type { Phase, Phases } from 'pipeline';
import { SupabaseStore, VIDEO_CLIPS_BUCKET, RENDERED_FRAMES_BUCKET, renderedFramePath, type SkillId } from 'supabase-client';

const SIGNED_URL_TTL_SECONDS = 3600;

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

/** One attempt's worth of stills to sign. `phases` is the extraction's own
 * resolved `key_frames`, never a hardcoded phase list: `renderedFramePath`
 * is keyed by phase name, so any other list signs URLs for objects that were
 * never rendered and misses every one that was. */
export interface StillUrlRequest {
  /** Caller's own handle for this attempt - the returned map is keyed by it. */
  key: string;
  skill: SkillId;
  extractionId: string;
  phases: Phases;
}

/**
 * Signs the stills for MANY attempts in a single storage request.
 *
 * One `createSignedUrl` per still meant five round trips per attempt - 110
 * for a 21-attempt history page, which was most of that endpoint's ~4s. Every
 * path across every attempt goes up in one call instead.
 *
 * A phase whose still could not be signed comes back `null`, exactly as it
 * did per-call: an undetected key frame has no rendered image, and the app
 * renders that as "Not detected" rather than an error.
 */
export async function stillUrlsForMany(
  store: SupabaseStore,
  requests: StillUrlRequest[],
): Promise<Map<string, Partial<Record<Phase, string | null>>>> {
  const paths = requests.flatMap((request) =>
    Object.keys(request.phases).map((phase) => renderedFramePath(request.skill, request.extractionId, phase)),
  );
  const [signed, versions] = await Promise.all([
    store.createSignedUrls(RENDERED_FRAMES_BUCKET, paths, SIGNED_URL_TTL_SECONDS),
    paths.length > 0 ? store.getStorageObjectVersions(RENDERED_FRAMES_BUCKET, paths) : Promise.resolve(new Map<string, string>()),
  ]);

  return new Map(
    requests.map((request) => [
      request.key,
      Object.fromEntries(
        Object.keys(request.phases).map((phase) => {
          const path = renderedFramePath(request.skill, request.extractionId, phase);
          return [phase, withVersion(signed.get(path) ?? null, versions.get(path))];
        }),
      ),
    ]),
  );
}

/**
 * Appends `#v=<last write>` to a signed URL. A fragment is never sent to the
 * server, so the URL loads exactly as before; the app reads it to build a
 * cache key that survives the token changing on every signing (see
 * app/lib/stillSource.ts). Without it, every poll and every history load
 * re-downloaded every still - the bulk of this project's Storage egress.
 */
export function withVersion(url: string | null, version: string | undefined): string | null {
  return url && version ? `${url}#v=${version}` : url;
}

/** Single-attempt convenience over `stillUrlsForMany` - one implementation,
 * two call shapes, so the batched and unbatched paths cannot drift. */
export async function stillUrlsFor(store: SupabaseStore, skill: SkillId, extractionId: string, phases: Phases): Promise<Partial<Record<Phase, string | null>>> {
  const urls = await stillUrlsForMany(store, [{ key: 'only', skill, extractionId, phases }]);
  return urls.get('only') ?? {};
}

/** Signs many clips' videos in one request, keyed by storage path. */
export async function videoUrlsFor(store: SupabaseStore, storagePaths: string[]): Promise<Map<string, string | null>> {
  return store.createSignedUrls(VIDEO_CLIPS_BUCKET, storagePaths, SIGNED_URL_TTL_SECONDS);
}

export async function videoUrlFor(store: SupabaseStore, storagePath: string): Promise<string | null> {
  return trySignedUrl(store, VIDEO_CLIPS_BUCKET, storagePath);
}
