import { cleanFramePath, RENDERED_FRAMES_BUCKET, type SupabaseStore } from 'supabase-client';
import type { Phases, Landmark } from 'pipeline';

/** Only sign objects that exist. A missing clean image is a legacy result,
 * not a broken URL that the UI should discover by downloading it. */
export async function cleanStillUrls(store: SupabaseStore, skill: string, extractionId: string, phases: Phases) {
  const entries = Object.keys(phases).map(phase => [phase, cleanFramePath(skill, extractionId, phase)] as const);
  const versions = await store.getStorageObjectVersions(RENDERED_FRAMES_BUCKET, entries.map(([, path]) => path));
  const available = entries.filter(([, path]) => versions.has(path));
  const signed = available.length ? await store.createSignedUrls(RENDERED_FRAMES_BUCKET, available.map(([, path]) => path), 3600) : new Map<string, string | null>();
  return Object.fromEntries(entries.map(([phase, path]) => {
    const url = signed.get(path);
    return [phase, url ? `${url}#v=${versions.get(path)}` : null];
  }));
}

export function phaseVisibility(images: Record<string, Landmark[] | null>) {
  return Object.fromEntries(Object.entries(images).filter(([, image]) => image !== null).map(([phase, image]) =>
    [phase, image!.map(point => Number.isFinite(point[3]) ? point[3] : 0)]));
}
