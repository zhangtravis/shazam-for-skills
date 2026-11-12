import { analyzeReferenceClip, parseClipTracks, stillSeekMs, type ClipTracks, type FrameLandmarks, type LateralityConfig, type Phases, type SkillDefinition } from 'pipeline';
import type { SupabaseStore } from 'supabase-client';
import { changedMetrics, changedPhases } from './referenceDrift';

/** Phase name -> video time of its still, from the same body timestamps the
 * phases were detected on. */
function phaseSeekTimes(frames: FrameLandmarks[], phases: Phases): Record<string, number> {
  return Object.fromEntries(Object.entries(phases).map(([phase, frame]) => [phase, stillSeekMs(frames, frame as number)]));
}

/** The ONE analysis of a server tracks object. track-references (dry run and
 * apply), reanalyze-references and verify-reference-phases all go through it,
 * so they cannot disagree about what the same bytes mean: the body and its
 * object tracks stay paired (a tennis contact is measured from the ball), and
 * seek times come from that same body. */
export function analyzeTracks(tracks: ClipTracks, skill: SkillDefinition) {
  const analysis = analyzeReferenceClip(tracks.body, skill.laterality as LateralityConfig, skill, { objects: tracks.objects });
  return { ...analysis, phaseSeekMs: phaseSeekTimes(tracks.body, analysis.phases) as Record<string, number> | undefined };
}

/** Server-derived reference phases must retain object signals on re-analysis.
 * A legacy on-device row has only landmarks, and no seek map: `phase_seek_ms`
 * is attempt-only data that those rows never carried. */
export async function analyzeStoredReference(
  row: { landmarks: FrameLandmarks[]; tracks_path?: string | null },
  skill: SkillDefinition,
  store: Pick<SupabaseStore, 'downloadTracks'>,
) {
  if (row.tracks_path) return analyzeTracks(parseClipTracks(await store.downloadTracks(row.tracks_path)), skill);
  return { ...analyzeReferenceClip(row.landmarks, skill.laterality as LateralityConfig, skill), phaseSeekMs: undefined };
}

/** Independently repairs seek-only drift, including missing or obsolete phases. */
export function changedSeekTimes(recomputed: Record<string, number>, stored: Record<string, number> | null | undefined): string[] {
  return [...new Set([...Object.keys(recomputed), ...Object.keys(stored ?? {})])]
    .filter((phase) => recomputed[phase] !== stored?.[phase]);
}

/** What re-analysing one stored reference row would change, and what that
 * obliges. A seek-only change is written (a tracked row keeps its phases and
 * seek times in step) but never asks for a band rebuild: bands are built from
 * `features` and stills drawn at `key_frames`, while `phase_seek_ms` is only
 * read for attempts (api's phase-frames route). Seek times are compared only
 * when the analysis produced them, i.e. for tracked rows. */
export function reanalysisChanges(
  analysis: { phases: Phases; metrics: object; phaseSeekMs?: Record<string, number> },
  row: { key_frames: Phases | null; features: unknown; phase_seek_ms?: Record<string, number> | null },
) {
  const phases = changedPhases(analysis.phases, row.key_frames);
  const metrics = changedMetrics(analysis.metrics as Record<string, unknown>, row.features);
  const seekTimes = analysis.phaseSeekMs ? changedSeekTimes(analysis.phaseSeekMs, row.phase_seek_ms) : [];
  return {
    phases, metrics, seekTimes,
    needsWrite: phases.length + metrics.length + seekTimes.length > 0,
    needsBandRebuild: phases.length + metrics.length > 0,
  };
}
