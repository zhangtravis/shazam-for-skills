import { LEFT_HIP, LEFT_SHOULDER, RIGHT_HIP, RIGHT_SHOULDER } from './landmarks';
import { MIRROR_PAIRS } from './mirror';

export type Point2 = [number, number];

/** Torso length (mid-shoulder to mid-hip) below which a pose is too small or
 * collapsed to scale from, in image heights. A real athlete in a usable clip
 * is an order of magnitude taller than this. */
export const MIN_TORSO_HEIGHTS = 0.02;

const TORSO_POINTS = [LEFT_SHOULDER, RIGHT_SHOULDER, LEFT_HIP, RIGHT_HIP];

/**
 * The reference's key-frame skeleton, redrawn on the athlete's body: anchored
 * at the athlete's mid-hip and scaled so the torsos are the same length.
 *
 * Why torso, not full height: phone clips crop or occlude the feet often
 * enough that height is unstable, while shoulders and hips are the most
 * reliably tracked points. Why no rotation fitting: a difference in lean is
 * frequently the flaw itself, so it must stay visible. Null (never a guess)
 * when either torso is missing or degenerate; the caller falls back to stills.
 *
 * Works in "image heights" (x scaled by aspect) so a portrait athlete and a
 * landscape reference compare in real proportions, not normalized ones.
 */
export function ghostPose(
  athlete: Point2[],
  athleteAspect: number,
  reference: Point2[],
  referenceAspect: number,
  mirror: boolean,
): Point2[] | null {
  const you = toHeights(athlete, athleteAspect);
  const ref = mirror ? mirrorPose(toHeights(reference, referenceAspect)) : toHeights(reference, referenceAspect);
  const youTorso = torso(you);
  const refTorso = torso(ref);
  if (!youTorso || !refTorso) return null;
  const scale = youTorso.length / refTorso.length;
  return ref.map(([x, y]) => [
    (youTorso.hip[0] + (x - refTorso.hip[0]) * scale) / athleteAspect,
    youTorso.hip[1] + (y - refTorso.hip[1]) * scale,
  ]);
}

function toHeights(points: Point2[], aspect: number): Point2[] {
  return points.map(([x, y]) => [x * aspect, y]);
}

/** Reflect across a vertical axis and swap every left/right pair, so the
 * mirrored body's "right wrist" is still labelled right. The axis position
 * is irrelevant: the hip anchor removes any translation. */
function mirrorPose(points: Point2[]): Point2[] {
  const out = points.map(([x, y]) => [-x, y] as Point2);
  for (const [a, b] of MIRROR_PAIRS) {
    if (a < out.length && b < out.length) [out[a], out[b]] = [out[b], out[a]];
  }
  return out;
}

function torso(points: Point2[]): { hip: Point2; length: number } | null {
  if (TORSO_POINTS.some((i) => !points[i] || !Number.isFinite(points[i][0]) || !Number.isFinite(points[i][1]))) return null;
  const hip: Point2 = [(points[LEFT_HIP][0] + points[RIGHT_HIP][0]) / 2, (points[LEFT_HIP][1] + points[RIGHT_HIP][1]) / 2];
  const shoulder: Point2 = [(points[LEFT_SHOULDER][0] + points[RIGHT_SHOULDER][0]) / 2, (points[LEFT_SHOULDER][1] + points[RIGHT_SHOULDER][1]) / 2];
  const length = Math.hypot(shoulder[0] - hip[0], shoulder[1] - hip[1]);
  return length < MIN_TORSO_HEIGHTS ? null : { hip, length };
}
