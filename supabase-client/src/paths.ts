import type { Phase } from 'pipeline';
import type { ClipRole, SkillId } from './types';

/**
 * Storage bucket layout (both buckets private - signed URL or the service
 * key required to read):
 *
 *   video-clips/<skill>/<role>/<filename>
 *     role is 'reference' or 'attempt' - the anon INSERT policy only
 *     allows writes under the attempt/ prefix (see
 *     supabase/migrations/0002_storage_policies.sql); reference clips are
 *     uploaded by server-side tooling with the service-role key.
 *
 *   rendered-frames/<skill>/<pose_extraction_id>/<phase>.png
 *     cached skeleton-overlay stills, regenerable from a pose_extractions
 *     row at any time.
 *
 * Every writer and reader of these buckets must build paths through the
 * functions below, never inline template strings, so the two can never
 * drift apart.
 */

export const VIDEO_CLIPS_BUCKET = 'video-clips';
export const RENDERED_FRAMES_BUCKET = 'rendered-frames';

export function videoClipPath(skill: SkillId, role: ClipRole, filename: string): string {
  return `${skill}/${role}/${filename}`;
}

export function renderedFramePath(skill: SkillId, poseExtractionId: string, phase: Phase): string {
  return `${skill}/${poseExtractionId}/${phase}.png`;
}
