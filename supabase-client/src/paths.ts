import type { Phase } from 'pipeline';
import type { ClipRole, SkillId } from './types';

/**
 * Storage bucket layout (both buckets private - signed URL or the
 * service key required to read):
 *
 *   video-clips/<skill>/<role>/<filename>
 *     Reference clip videos (role='reference') and, for server tracking,
 *     the full attempt video the app uploads (role='attempt') for the GPU
 *     tracker; it is deleted after tracking (and by delete-my-data). Reads are
 *     scoped to the owning
 *     user: the SELECT policy resolves this path back to its video_clips row
 *     (storage_path = name) and applies the same reference-or-own rule the
 *     table itself uses. See supabase/migrations/0004_storage_access_scoping.sql.
 *
 *   rendered-frames/<skill>/<pose_extraction_id>/<phase>.jpg
 *     cached skeleton-overlay stills, regenerable from a pose_extractions
 *     row at any time. Segment 2 is what its SELECT policy scopes on, so a
 *     frame is visible exactly when its extraction is.
 *
 *     JPEG, not PNG: this is a fully opaque, flattened composite (photo +
 *     drawn lines, format.opaque = true on the Swift side) with no
 *     transparency to preserve, so PNG bought nothing but 5-10x the bytes
 *     over both the phone's upload and the results screen's download of the
 *     same still. Changed 2026-09 - any pre-existing `.png` object is now
 *     orphaned, not migrated (pre-launch, no real user data to preserve).
 *
 *     As of issue #44 the app writes here directly, twice: the base skeleton
 *     right after on-device analysis and the same still re-drawn with a flaw
 *     callout once coaching lands. Segment 2 is still the pose_extractions
 *     id its SELECT policy scopes on - the app only gets these paths as
 *     signed upload URLs api/ minted, so it never builds one itself.
 *
 * There are no client write policies on any bucket. Every upload goes
 * through the service-role key, or through a signed upload URL that key
 * minted - a signed URL is authorized by its signature, not by RLS.
 *
 * Every writer and reader of these buckets must build paths through the
 * functions below, never inline template strings, so the two can never
 * drift apart. The read policies now depend on that: an object whose path
 * does not match its video_clips.storage_path is unreadable by anyone but
 * the service key.
 */

export const VIDEO_CLIPS_BUCKET = 'video-clips';
export const RENDERED_FRAMES_BUCKET = 'rendered-frames';
/** Private, service role only: the GPU tracker's gzipped ClipTracks output
 * (attempts at `tracksPath`, reference re-tracking runs under
 * `<skill>/reference-runs/<runId>/`, each run with its JSON review report). */
export const TRACKS_BUCKET = 'tracks';

export function videoClipPath(skill: SkillId, role: ClipRole, filename: string): string {
  return `${skill}/${role}/${filename}`;
}

/** `tracks/<skill>/<clipId>.tracks.json.gz` - one object per attempt clip,
 * written by the tracker through a signed upload URL. */
export function tracksPath(skill: SkillId, clipId: string): string {
  return `${skill}/${clipId}.tracks.json.gz`;
}

export function renderedFramePath(skill: SkillId, poseExtractionId: string, phase: Phase): string {
  return `${skill}/${poseExtractionId}/${phase}.jpg`;
}

/** Unannotated companion image; keeps the extraction-scoped read policy and
 * preserves baked-in overlays for older clients. */
export function cleanFramePath(skill: SkillId, poseExtractionId: string, phase: Phase): string {
  return `${skill}/${poseExtractionId}/${phase}.clean.jpg`;
}

/** One path segment: anything else could land outside the run folder. */
function runSegment(caller: string, segment: string): string {
  if (!/^[A-Za-z0-9_-]+$/.test(segment)) throw new Error(`${caller}: invalid path segment`);
  return segment;
}

/** `tracks/<skill>/reference-runs/<runId>/<clipId>.tracks.json.gz` - one
 * reference clip's tracks from one `track-references` run, written ONCE by the
 * tracker through a signed upload URL. A `gpu_server` reference row's
 * `tracks_path` points at exactly this object: the tracker's own bytes, never
 * a re-serialised copy. A fresh run id per run means no object is ever
 * overwritten; a run that is never applied leaves a harmless folder behind. */
export function referenceTracksPath(skill: SkillId, clipId: string, runId: string): string {
  const run = runSegment('referenceTracksPath', runId);
  return `${skill}/reference-runs/${run}/${runSegment('referenceTracksPath', clipId)}.tracks.json.gz`;
}

/** `tracks/<skill>/reference-runs/<runId>/report.json` - the reviewed
 * dry-run report that `track-references --apply --run <runId>` re-checks
 * before it writes any row. Lives beside the tracks it describes, so the run
 * can be applied from any checkout and a sweep of the folder removes both. */
export function referenceRunReportPath(skill: SkillId, runId: string): string {
  return `${skill}/reference-runs/${runSegment('referenceRunReportPath', runId)}/report.json`;
}
