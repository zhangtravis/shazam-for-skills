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

/**
 * World-space straight-line distance from the working wrist to the working
 * shoulder - how far the arm has reached away from the torso, regardless of
 * which direction. Added for tennis (issue #22): a forehand/backhand's
 * contact point is NOT reliably a local extremum of wristYImage (measured on
 * real-clip-forehand-dimitrov-rep1 - the wrist rises to a genuine peak at
 * the top of the backswing, then descends *monotonically* through contact,
 * follow-through and recovery, with no local reversal to search for) nor of
 * elbowAngle alone (a loopy backswing can hold the arm nearly as extended as
 * contact does, producing an earlier, smaller local peak that a
 * nearest-extremum walk commits to and never re-extends past - the exact
 * "commit to the first reversal" property that makes that walk correct for
 * basketball/golf makes it wrong here). Distance from the shoulder is
 * clean on the same clip: it rises monotonically from ready, peaks sharply
 * and singularly near contact (measured: 0.359 at ready -> 0.516 at the
 * peak -> 0.450 by recovery), because the arm is reaching AWAY from the body
 * specifically to meet the ball, not merely straightening. Timing-only
 * (never a reported metric) - so unlike a reported metric it does not need
 * to be a ratio for athlete-size invariance; only the FRAME of its extremum
 * is used, never its value.
 */
export function armExtension(world: WorldLandmark[], side: Side): number {
  const [s, w] = side === 'right' ? [L.RIGHT_SHOULDER, L.RIGHT_WRIST] : [L.LEFT_SHOULDER, L.LEFT_WRIST];
  return norm(sub(world[w], world[s]));
}

/**
 * World-space speed (meters/second) of the working wrist between the
 * previous detected frame and this one. `prevWorld === null` (the clip's
 * first detected frame, or no prior detection to compare against) reads as
 * "at rest" rather than an error - matching `initial_plateau`'s own
 * assumption that a clip opens with the athlete still, and avoiding a
 * spurious speed spike from comparing across an undetected gap that isn't
 * this function's job to know about (the caller passes the true elapsed
 * time since the last DETECTED frame, not a fixed 1/fps, precisely so a
 * dropped-detection gap widens dtSeconds instead of silently shrinking it).
 *
 * Added for tennis (issue #22): armExtension's single global max after
 * backswingTop is contact for a forehand (see armExtension's own doc
 * comment) but NOT for a one-handed backhand - measured on real clips
 * (federer-a/b/courtlevel, wawrinka), the backhand's follow-through
 * extends the arm FURTHER from the shoulder than contact does (the
 * opposite of forehand's wrap-around finish), so armExtension's max lands
 * on the held finish, 20-40 frames past the true strike. Wrist speed does
 * not have this failure mode: contact is where the racket head (and
 * therefore the wrist driving it) is moving fastest for both stroke
 * shapes - a real physical event, not a shape that happens to match one
 * stroke's finish. Verified on the same four backhand clips before this
 * was adopted - see content/skills/tennis-backhand-one-handed.json's
 * `contact` phase declaration and docs/PIPELINE.md for the numbers.
 */
export function wristSpeed(prevWorld: WorldLandmark[] | null, world: WorldLandmark[], side: Side, dtSeconds: number): number {
  if (prevWorld === null || dtSeconds <= 0) return 0;
  const idx = side === 'right' ? L.RIGHT_WRIST : L.LEFT_WRIST;
  return norm(sub(world[idx], prevWorld[idx])) / dtSeconds;
}
