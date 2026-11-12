import { analyzeReferenceClip, parseClipTracks, stillSeekMs, type FrameLandmarks, type LateralityConfig, type SkillDefinition } from 'pipeline';
import type { SupabaseStore } from 'supabase-client';

/** Server-derived reference phases must retain object signals on re-analysis.
 * Tracks body and objects stay paired; legacy rows retain stored landmarks. */
export async function analyzeStoredReference(
  row: { landmarks: FrameLandmarks[]; tracks_path?: string | null },
  skill: SkillDefinition,
  store: Pick<SupabaseStore, 'downloadTracks'>,
) {
  const tracks = row.tracks_path ? parseClipTracks(await store.downloadTracks(row.tracks_path)) : undefined;
  const frames = tracks?.body ?? row.landmarks;
  const analysis = tracks
    ? analyzeReferenceClip(frames, skill.laterality as LateralityConfig, skill, { objects: tracks.objects })
    : analyzeReferenceClip(frames, skill.laterality as LateralityConfig, skill);
  const phaseSeekMs = Object.fromEntries(Object.entries(analysis.phases).map(([phase, frame]) => [phase, stillSeekMs(frames, frame)]));
  return { ...analysis, phaseSeekMs };
}

/** Independently repairs seek-only drift, including missing or obsolete phases. */
export function changedSeekTimes(recomputed: Record<string, number>, stored: Record<string, number> | null | undefined): string[] {
  return [...new Set([...Object.keys(recomputed), ...Object.keys(stored ?? {})])]
    .filter((phase) => recomputed[phase] !== stored?.[phase]);
}
