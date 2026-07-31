import type { FrameLandmarks, WorldLandmark } from './types';
import { computeCameraOrientation, orientationToYawDegrees } from './cameraAngle';

export interface CanonicalizedClip {
  /** Same frames, `.world` rotated into the canonical frame; `.image`,
   * `.detected`, `.frameIdx`, `.timestampMs` untouched. */
  frames: FrameLandmarks[];
  /** The single per-clip yaw this rotation undid - see
   * `orientationToYawDegrees`'s own doc comment for what "0" means. */
  yawDegrees: number;
}

/** Rotates one world point about the vertical (y) axis by `-yawRadians`,
 * leaving y untouched - world landmarks are already roughly gravity-aligned
 * in y (see types.ts), so this is a 2D rotation in the x-z plane, not a
 * full 3D solve. */
function rotateAboutY(point: WorldLandmark, yawRadians: number): WorldLandmark {
  const [x, y, z] = point;
  const cos = Math.cos(-yawRadians);
  const sin = Math.sin(-yawRadians);
  return [x * cos - z * sin, y, x * sin + z * cos];
}

/**
 * Rotates a clip's world landmarks into a single, consistent body-canonical
 * frame - x-axis = the subject's own left-right axis, z-axis = their own
 * forward direction, not the camera's - so any metric that depends on an
 * absolute lateral/forward axis (as opposed to a single-joint angle, which
 * is already rotation-invariant on its own) is comparable across clips
 * filmed from different azimuths.
 *
 * A. Estimate yaw ONCE per clip via `computeCameraOrientation`, which
 *    averages the shoulder-line direction over every detected frame. The
 *    spec this implements calls for averaging over "a stable window - the
 *    setup phase, before the motion starts" specifically, to avoid the more
 *    dynamic release/follow-through frames adding jitter. This function
 *    uses the whole-clip average instead, for one reason: `docs/design/README.md`'s
 *    pipeline diagram runs Canonicalize BEFORE key-event detection, so
 *    "the setup phase" is not yet known at this point and using it would
 *    be circular. `computeCameraOrientation`'s own doc comment already
 *    argues the whole-clip average is robust for this specific motion (a
 *    free throw does not yaw much relative to the camera during the shot),
 *    so this substitutes a larger, already-implemented sample for a
 *    narrower one that isn't available yet at this stage - revisit if a
 *    real clip shows the whole-clip average drifting from a true
 *    pre-motion window.
 * B. Rotate every frame's world landmarks by the negative of that yaw.
 *
 * Deliberately does NOT touch image-space landmarks - those exist only to
 * place a rendered overlay on the original video pixels, which are
 * necessarily still in the camera's own frame.
 *
 * What this does NOT fix: MediaPipe's own per-view estimation noise
 * (monocular depth accuracy varies with self-occlusion). This corrects the
 * axis-DEFINITION mismatch between clips, not the model's measurement
 * error - see docs/PIPELINE.md's canonicalization section for what was
 * empirically measured about the size of that remaining gap.
 */
export function canonicalizeFrames(frames: FrameLandmarks[]): CanonicalizedClip {
  // This stage runs unconditionally before the validity gate (see
  // analyzeAttempt.ts) - degenerate input (empty clip, nobody detected) must
  // still reach that gate for a proper user-facing rejection rather than an
  // internal crash here, so this can't propagate computeCameraOrientation's
  // own "no detected frames" throw. yawDegrees: 0 is a harmless no-op
  // rotation; there is nothing to canonicalize when there is no pose data.
  if (!frames.some((f) => f.detected && f.world)) return { frames, yawDegrees: 0 };
  const orientation = computeCameraOrientation(frames);
  const yawDegrees = orientationToYawDegrees(orientation);
  const yawRadians = (yawDegrees * Math.PI) / 180;
  const canonicalFrames = frames.map((f) => {
    if (!f.detected || !f.world) return f;
    return { ...f, world: f.world.map((p) => rotateAboutY(p, yawRadians)) };
  });
  return { frames: canonicalFrames, yawDegrees };
}
