import type { FrameLandmarks } from './types';
import * as L from './landmarks';

/** Unit vector in the world-space horizontal (x, z) plane. */
export type OrientationVector = [number, number];

/**
 * Computes the shooter's body orientation relative to the camera: the unit
 * vector (in the horizontal x-z plane) from the left shoulder to the right
 * shoulder, averaged across every detected frame in the clip. This encodes
 * which plane of the body the camera is viewing:
 *   - close to (±1, 0): camera views the frontal/coronal plane (a front or
 *     back view) - shoulders spread mostly left-right relative to camera.
 *   - close to (0, ±1): camera views the sagittal plane (a side view) -
 *     shoulders spread mostly toward/away from the camera, in depth.
 *
 * Averaged over the whole clip rather than read from one frame: a single
 * frame can have noisy landmarks, and a free-throw motion doesn't
 * typically involve much yaw rotation relative to the camera during the
 * shot itself, so the average is both more robust and still representative.
 *
 * Stored per extraction as descriptive metadata (`canonical_yaw_degrees`,
 * via `orientationToYawDegrees` below) - camera angle no longer gates which
 * reference data an attempt is diffed against (there is one tolerance
 * profile per skill, not one per angle group - see docs/ARCHITECTURE.md),
 * but the orientation is still useful for QA (e.g. spotting a reference
 * clip whose shooting-side detection is suspect because it's a back/front
 * view - see docs/PIPELINE.md §4).
 */
export function computeCameraOrientation(frames: FrameLandmarks[]): OrientationVector {
  let sumX = 0;
  let sumZ = 0;
  let count = 0;
  for (const f of frames) {
    if (!f.detected || !f.world) continue;
    const left = f.world[L.LEFT_SHOULDER];
    const right = f.world[L.RIGHT_SHOULDER];
    sumX += right[0] - left[0];
    sumZ += right[2] - left[2];
    count++;
  }
  if (count === 0) throw new Error('computeCameraOrientation: no detected frames');
  const avgX = sumX / count;
  const avgZ = sumZ / count;
  const magnitude = Math.sqrt(avgX * avgX + avgZ * avgZ);
  if (magnitude === 0) return [1, 0]; // degenerate (e.g. all-zero synthetic input) - arbitrary but stable fallback
  return [avgX / magnitude, avgZ / magnitude];
}

/** Degrees in (-180, 180], purely descriptive (no fixed real-world
 * reference - 0 is an arbitrary but stable convention, "shoulders spread
 * along +x with no depth separation"). Two clips' yaw values are only
 * meaningful relative to each other, not against an absolute compass
 * direction. */
export function orientationToYawDegrees(orientation: OrientationVector): number {
  const [x, z] = orientation;
  return (Math.atan2(z, x) * 180) / Math.PI;
}

/**
 * Which body plane a stored `canonical_yaw_degrees` describes.
 *
 * `orientationToYawDegrees` is `atan2(z, x)`, so a shoulder line spread
 * left-right relative to the camera (coronal) lands near 0 or +/-180, and one
 * spread in depth (sagittal) lands near +/-90. Fold the angle into [0, 90]
 * and split at 45.
 */
export function classifyCameraView(yawDegrees: number): 'coronal' | 'sagittal' {
  const d = Math.abs(yawDegrees);
  const folded = d > 90 ? 180 - d : d;
  return folded < 45 ? 'coronal' : 'sagittal';
}
