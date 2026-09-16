/** The two lookups this needs, structurally - so skill-registry stays free of
 * a supabase-client dependency and `SupabaseStore` satisfies it as-is. */
export interface ReferenceClipLookup<Clip> {
  getVideoClipByLabel(skill: string, label: string): Promise<Clip | null>;
  getPrimaryReferenceClip(skill: string): Promise<Clip | null>;
}

/**
 * The one reference clip the app shows beside the athlete's own stills.
 *
 * A skill names it (`displayReferenceLabel`, content/skills/<id>.json) and
 * that choice wins; the caller reads the label off the skill (the registry is
 * a bundled object in the deployed functions and a filesystem read on a
 * laptop, so this module takes neither); only a skill that names nothing falls back to
 * `getPrimaryReferenceClip`'s oldest row. A declared-but-missing label
 * resolves to NULL rather than quietly serving the oldest clip instead:
 * showing the wrong reference is the bug this exists to fix (live on
 * 2026-09-15 every forehand comparison paired a front-view attempt with a
 * back-view coach), and no reference at all is honest. `npm run
 * verify-reference-stills --workspace scripts` fails when a declared label
 * has no clip, so the gap is caught in tooling rather than on a phone.
 */
export async function displayReferenceClip<Clip>(
  store: ReferenceClipLookup<Clip>,
  skill: string,
  declaredLabel: string | undefined,
): Promise<Clip | null> {
  if (declaredLabel === undefined) return store.getPrimaryReferenceClip(skill);
  return store.getVideoClipByLabel(skill, declaredLabel);
}
