import type { Phase } from 'pipeline';
import type { ClipRole, SkillId } from './types';

/**
 * Storage bucket layout (both buckets private - signed URL or the
 * service key required to read):
 *
 *   video-clips/<skill>/<role>/<filename>
 *     Reference clip videos (role='reference'). Attempt videos never land
 *     here as of ADR 0015 - extraction and stills are both derived on-device
 *     instead, so a full attempt video has no server-side use. Reads are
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
/** Private, service role only: the GPU tracker's gzipped ClipTracks output. */
export const TRACKS_BUCKET = 'tracks';

export function videoClipPath(skill: SkillId, role: ClipRole, filename: string): string {
  return `${skill}/${role}/${filename}`;
}

/** `video-clips/<skill>/live-check/<filename>` - a scratch copy of a local
 * video that scripts/liveTrackClips.ts uploads so the deployed tracker can
 * download it, and deletes when the clip is tracked. No video_clips row points
 * here, so only the service key (or a URL it signed) can read it, and
 * `prune-storage` sweeps one a crashed run left behind as an orphan video. */
export const LIVE_CHECK_SEGMENT = 'live-check';

export function liveCheckVideoPath(skill: SkillId, filename: string): string {
  // One path segment: a filename with a slash would land outside the scratch folder.
  if (!/^[A-Za-z0-9._-]+$/.test(filename) || filename.startsWith('.')) {
    throw new Error(`liveCheckVideoPath: "${filename}" is not a plain file name`);
  }
  return `${skill}/${LIVE_CHECK_SEGMENT}/${filename}`;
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

/** Unique per-run reference output: scratch is never a row's durable tracks. */
export function referenceTracksPath(skill: SkillId, clipId: string, runId: string, scratch = false): string {
  for (const segment of [clipId, runId]) {
    if (!/^[A-Za-z0-9_-]+$/.test(segment)) throw new Error('referenceTracksPath: invalid path segment');
  }
  return `${skill}/reference-runs/${runId}/${clipId}${scratch ? '.scratch' : ''}.tracks.json.gz`;
}
