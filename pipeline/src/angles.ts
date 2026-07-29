import type { WorldLandmark, Landmark, Side } from './types';
import * as L from './landmarks';

function sub(a: WorldLandmark, b: WorldLandmark): WorldLandmark {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}
function dot(a: WorldLandmark, b: WorldLandmark): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
function norm(a: WorldLandmark): number {
  return Math.sqrt(dot(a, a));
}

/** Angle at pVertex formed by rays to pA and pC, in degrees - the generic
 * three-point joint-angle formula (elbow: shoulder-elbow-wrist, knee:
 * hip-knee-ankle), always computed from world-space coordinates. */
export function jointAngle(pA: WorldLandmark, pVertex: WorldLandmark, pC: WorldLandmark): number {
  const v1 = sub(pA, pVertex);
  const v2 = sub(pC, pVertex);
  const n1 = norm(v1);
  const n2 = norm(v2);
  if (n1 === 0 || n2 === 0) return NaN;
  const cosTheta = Math.max(-1, Math.min(1, dot(v1, v2) / (n1 * n2)));
  return (Math.acos(cosTheta) * 180) / Math.PI;
}

export function elbowAngle(world: WorldLandmark[], side: Side): number {
  const [s, e, w] = side === 'right'
    ? [L.RIGHT_SHOULDER, L.RIGHT_ELBOW, L.RIGHT_WRIST]
    : [L.LEFT_SHOULDER, L.LEFT_ELBOW, L.LEFT_WRIST];
  return jointAngle(world[s], world[e], world[w]);
}

export function kneeAngle(world: WorldLandmark[], side: Side): number {
  const [h, k, a] = side === 'right'
    ? [L.RIGHT_HIP, L.RIGHT_KNEE, L.RIGHT_ANKLE]
    : [L.LEFT_HIP, L.LEFT_KNEE, L.LEFT_ANKLE];
  return jointAngle(world[h], world[k], world[a]);
}

/**
 * Angle of the upper arm (shoulder->elbow) from vertical, in degrees.
 *
 * MediaPipe world landmarks are y-down, the SAME convention as image-space -
 * a smaller/more-negative y is higher up physically, not larger. "Up" is
 * therefore (0,-1,0), not (0,1,0). This is easy to get backwards and it will
 * NOT crash if you do - it silently produces a plausible-looking but wrong
 * number (off by roughly 180 minus the true value). Verify empirically
 * against one known raised-arm frame in any new runtime/binding before
 * trusting this - see docs/PIPELINE.md §3.
 */
export function elbowFlare(world: WorldLandmark[], side: Side): number {
  const [s, e] = side === 'right' ? [L.RIGHT_SHOULDER, L.RIGHT_ELBOW] : [L.LEFT_SHOULDER, L.LEFT_ELBOW];
  const v = sub(world[e], world[s]);
  const up: WorldLandmark = [0, -1, 0];
  const n = norm(v);
  if (n === 0) return NaN;
  const cosTheta = Math.max(-1, Math.min(1, dot(v, up) / n));
  return (Math.acos(cosTheta) * 180) / Math.PI;
}

/** ankle-to-ankle world distance / shoulder-to-shoulder world distance - a
 * ratio, so doubly scale-invariant regardless of camera distance. */
export function stanceWidthRatio(world: WorldLandmark[]): number {
  const ankleDist = norm(sub(world[L.LEFT_ANKLE], world[L.RIGHT_ANKLE]));
  const shoulderDist = norm(sub(world[L.LEFT_SHOULDER], world[L.RIGHT_SHOULDER]));
  if (shoulderDist === 0) return NaN;
  return ankleDist / shoulderDist;
}

/** Image-space wrist y, used ONLY for phase timing (keyEvents.ts) - never
 * as a reported/compared metric, since image-space is camera-dependent. */
export function wristYImage(image: Landmark[], side: Side): number {
  const idx = side === 'right' ? L.RIGHT_WRIST : L.LEFT_WRIST;
  return image[idx][1];
}
