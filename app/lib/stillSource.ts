/**
 * The `source` for a still served by `api/`.
 *
 * A signed URL carries a new token every time it is signed, and expo-image
 * caches by URL, so each 2s poll and each history load used to re-download
 * every still - the bulk of this project's Supabase Storage egress. `api/`
 * appends `#v=<last write>` (api/src/media.ts's `withVersion`); the path plus
 * that version is stable for as long as the image is unchanged, and changes
 * when a still is rewritten in place (base skeleton, then the flaw callout).
 *
 * No version means an older server: no cacheKey, so behaviour is exactly what
 * it was rather than risking a stale callout.
 */
export function stillSource(uri: string): { uri: string; cacheKey?: string } {
  const version = /#v=([^#&]+)$/.exec(uri)?.[1];
  if (!version) return { uri };
  return { uri, cacheKey: `${uri.split(/[?#]/)[0]}@${version}` };
}
