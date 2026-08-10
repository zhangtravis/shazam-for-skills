import type { Phase } from 'pipeline';
import type { ClipRole, SkillId } from './types';

/**
 * Storage bucket layout (all three buckets private - signed URL or the
 * service key required to read):
 *
 *   video-clips/<skill>/<role>/<filename>
 *     Reference clip videos (role='reference'). Attempt videos never land
 *     here as of ADR 0015 - extraction and stills are both on-device/derived
 *     from on-device stills instead (see attempt-stills below), so a full
 *     attempt video has no server-side use. Reads are scoped to the owning
 *     user: the SELECT policy resolves this path back to its video_clips row
 *     (storage_path = name) and applies the same reference-or-own rule the
 *     table itself uses. See supabase/migrations/0004_storage_access_scoping.sql.
 *
 *   attempt-stills/<skill>/<clip_id>/<phase>.jpg
 *     The raw (un-annotated) per-phase stills the app extracts on-device
 *     (ADR 0015) - what both mocapWorker.ts and coachWorker.ts read instead
 *     of downloading a video. Segment 2 is a video_clips primary key, not a
 *     pose_extractions one (these are uploaded before that row exists) - see
 *     supabase/migrations/0010_attempt_stills_bucket.sql.
 *
 *   rendered-frames/<skill>/<pose_extraction_id>/<phase>.png
 *     cached skeleton-overlay stills, regenerable from a pose_extractions
 *     row at any time. Segment 2 is what its SELECT policy scopes on, so a
 *     frame is visible exactly when its extraction is.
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
export const ATTEMPT_STILLS_BUCKET = 'attempt-stills';

export function videoClipPath(skill: SkillId, role: ClipRole, filename: string): string {
  return `${skill}/${role}/${filename}`;
}

export function renderedFramePath(skill: SkillId, poseExtractionId: string, phase: Phase): string {
  return `${skill}/${poseExtractionId}/${phase}.png`;
}

export function attemptStillPath(skill: SkillId, clipId: string, phase: Phase): string {
  return `${skill}/${clipId}/${phase}.jpg`;
}
