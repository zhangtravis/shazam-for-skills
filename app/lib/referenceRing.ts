import { JOINT_TO_LANDMARKS, projectLandmark } from 'pipeline';
import { projectIntoCrop, type CropRect } from './bodyFrame';

/** Diameter in points. Large enough to read against a busy frame, small
 * enough not to hide the joint it is marking. */
export const REFERENCE_RING_SIZE = 44;

/**
 * Where to place the ring marking the reference clip's own position for the
 * joint the coach flagged - or null when there is nothing to mark.
 *
 * Every decision lives here so the component is a circle and nothing else.
 *
 * Note the contrast with `buildOverlayPlan`, which THROWS on a joint it
 * cannot place: that function is the single source of truth for what an
 * overlay contains, so an unmappable joint there is a real bug and a
 * silently-missing callout is indistinguishable from a phase the coach chose
 * not to flag. Here the reference still is already correct without the ring,
 * and taking the whole card down over a decoration would be the worse
 * failure. Warned, never silent.
 */
export function referenceRingPosition(
  landmarks: Array<[number, number]> | null,
  joint: string | null,
  side: string | null,
  container: { width: number; height: number },
  aspect: number,
  // The window the still is framed to (lib/bodyFrame.ts). Null means the
  // whole image is shown letterboxed, the original projection.
  crop: CropRect | null = null,
): { left: number; top: number } | null {
  if (!landmarks || !joint) return null;
  const pair = JOINT_TO_LANDMARKS[joint];
  if (!pair) {
    console.warn(`[referenceRing] no landmark mapping for priority joint "${joint}"`);
    return null;
  }
  const point = landmarks[side === 'left' ? pair[0] : pair[1]];
  if (!point) return null;
  if (crop) {
    // A joint outside the framed window has no honest place to be drawn.
    const framed = projectIntoCrop(point, crop, container, aspect);
    return framed ? { left: framed.x - REFERENCE_RING_SIZE / 2, top: framed.y - REFERENCE_RING_SIZE / 2 } : null;
  }
  const { x, y } = projectLandmark(point, container, aspect);
  return { left: x - REFERENCE_RING_SIZE / 2, top: y - REFERENCE_RING_SIZE / 2 };
}
