import type { FrameLandmarks } from './types';
import * as L from './landmarks';

/**
 * Key events of ONE club/bat swing, located from the hands alone: where the
 * two wrists are (image space) and how fast they move. Built for golf, where
 * the earlier per-phase strategies (initial_plateau -> global_extremum_after
 * -> nearest local extrema) held up on curated tour footage but collapsed on
 * real phone recordings - `impact`/`finish` landing on `top` on 10 of 12
 * organic clips (scripts/harvest-inbox/golf/, 2026-09-13/14).
 *
 * Why the old chain failed, and what replaces each link:
 *
 * - It started from the clip's first still period and walked forward. Real
 *   clips open with waggles, a peace sign to the camera (IMG_9732, the real
 *   swing is the last second of eight), or with the backswing already under
 *   way. So this anchors on the one event that is unmistakable in every
 *   real swing instead: the downswing, the fastest DROP of the hands in the
 *   whole clip. Waggles and posing are an order of magnitude slower.
 * - It used frame-count smoothing windows, which cannot serve both a
 *   ~7-frame phone-video downswing and a ~130-frame slow-motion one. Every
 *   walk here is VALUE-based instead: it stops once the hands have come
 *   back by `PROMINENCE` of the clip's own hand-height range, which is
 *   independent of frame rate and playback speed. Short wobbles in a slow
 *   backswing (IMG_9725, a 0.034 dip on a 0.15 range) no longer end a walk.
 * - `address` used hand HEIGHT alone. One of the two real golfers starts his
 *   takeaway with the hands dropping and moving horizontally before they
 *   rise, so a height threshold landed mid-takeaway with the club already
 *   waist-high (IMG_9725/9729/9730/9735). Address is now the last moment
 *   the hands were STILL before the swing, measured in 2D.
 * - `finish` was the first local max after impact, which on real clips is
 *   mid follow-through (hands peak, then settle lower as the body wraps).
 *   It is now the moment the pose settles once the hands are high.
 *
 * Every threshold below was chosen on the 12 organic clips (5 right-handed,
 * 7 left-handed, each verified against the rendered video frames) plus the
 * two curated fixtures, then perturbed +/-50% to confirm no result sits on
 * a knife edge - see each constant.
 */

/** A walk toward an extremum stops once the signal has come back this
 * fraction of the clip's hand-height range from the best value seen.
 * 0.13 and 0.3 give identical top/impact on every clip; 0.3 moves one
 * finish by 16 frames. */
const PROMINENCE = 0.2;

/** A descent must fall at least this fraction of the clip's hand-height
 * range to be the downswing - waggles and setting the club down do not. */
const DOWNSWING_MIN_DROP_FRACTION = 0.5;

/** Impact is the centre of the run of frames within this fraction of the
 * range of the lowest hand point - a slow-motion swing has a flat bottom
 * spanning ~25 frames, and its lowest raw sample is noise. */
const IMPACT_FLAT_FRACTION = 0.05;

/** "Hands low" before the backswing: within this fraction of the way from
 * the pre-swing minimum to the top. 0.12 let IMG_9732's search jump 93
 * frames back into the golfer posing for the camera; 0.2 and 0.3 agree on
 * every clip, so this sits between them. */
const ADDRESS_LOW_FRACTION = 0.25;

/** Never walk back past hands this high while looking for address - that is
 * a previous raise (a practice swing, a gesture), not the setup. */
const ADDRESS_CEILING_FRACTION = 0.5;

/** Hands are still when their speed is below this fraction of the swing's
 * own peak speed (90th percentile, top to finish). Relative, so slow motion
 * and real time use the same number. */
const STILL_FRACTION = 0.12;

/** The finish has been reached once the hands are this high... */
const FINISH_REACH_FRACTION = 0.8;
/** ...and has settled once they move slower than this fraction of peak
 * speed. Looser than STILL_FRACTION: few golfers freeze their finish, and
 * the real clips' finishes settle at 10-25% of peak speed. */
const FINISH_SETTLE_FRACTION = 0.25;
/** Stop looking for a settled finish once the hands have dropped back below
 * this fraction of the follow-through height - the club is being lowered. */
const FINISH_FLOOR_FRACTION = 0.5;

/** Speed is measured as displacement over a lag of (downswing frames / this)
 * frames, and median-filtered over twice that. At phone frame rates the lag
 * is 1 frame; on the 130-frame slow-motion downswing it is 13, which keeps
 * real motion above per-frame landmark noise. */
const TEMPO_DIVISOR = 10;

/** Per-sample inputs, one entry per DETECTED frame, in frame order. */
export interface SwingSamples {
  /** Hand height in image space, up-positive (1 - wrist-centre y). */
  height: number[];
  /** Hand x in image space (wrist-centre x). */
  x: number[];
  /** Torso length in image space - the scale speed is measured in. */
  scale: number[];
  /** Frame index of each sample, when known. Missed detections leave gaps
   * between consecutive samples; cut detection divides a jump by the frames
   * it spans, so a fast downswing across two undetected, motion-blurred
   * frames is not mistaken for an edit. */
  frame?: number[];
}

/** Positions into the SwingSamples arrays, not frame indices. */
export interface SwingEvents {
  address: number;
  top: number;
  impact: number;
  finish: number;
  /** The furthest the hands rise after impact - the end of the rotation
   * `stance_handedness` measures. */
  followThroughPeak: number;
  /** False when the clip has no still, hands-low moment before the top of
   * the backswing - recording began after the swing had started. `address`
   * is then the first sample and equals `top` or sits inside the backswing;
   * a caller must not present it as a setup position. */
  addressFound: boolean;
}

function smooth3(v: number[]): number[] {
  return v.map((_, i) => {
    let sum = 0;
    let count = 0;
    for (let k = Math.max(0, i - 1); k <= Math.min(v.length - 1, i + 1); k++) {
      sum += v[k]!;
      count++;
    }
    return sum / count;
  });
}

/** Walks from `start` in `dir`, tracking the most extreme value, until the
 * signal comes back more than `tolerance` from it. Returns the extreme's
 * position. Deliberately the "running best with a prominence break" that
 * docs/PIPELINE.md §6.2 warns can re-extend onto an unrelated peak - here
 * the break is a large fraction of the swing's own range, and the only
 * thing on the far side of a golf top/impact/finish is a return of about
 * that whole range, so there is no unrelated peak within reach. */
function walkToExtremum(s: number[], start: number, dir: 1 | -1, wantMax: boolean, tolerance: number): number {
  let best = start;
  for (let p = start + dir; p >= 0 && p < s.length; p += dir) {
    if (wantMax ? s[p]! > s[best]! : s[p]! < s[best]!) best = p;
    else if (Math.abs(s[p]! - s[best]!) > tolerance) break;
  }
  return best;
}

function percentile(values: number[], q: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))]!;
}

/** A frame-to-frame hand jump this large (torso lengths)... */
const CUT_MIN_JUMP = 1.0;
/** ...that is also this many times the hand motion in the frames either
 * side of it is an edit, not motion. Hands cannot cover a torso length in
 * one frame and then stop dead; a downswing is fast for several frames in
 * a row. Measured, 2026-09-14: the fastest single-frame hand move in any
 * real golf swing available (12 organic, 5 reference) is 0.78; a real user
 * upload (attempt fe760770) that opens on the finish of a previous swing
 * and hard-cuts to the next setup jumps 1.58, against 0.007 and 0.19 either
 * side. Left in, that cut was the "fastest drop in the clip" and every key
 * event - and the golfer's handedness - came out wrong. */
const CUT_ISOLATION_RATIO = 4;

/** Finds editing cuts and returns the longest run of samples between them,
 * as [start, end] inclusive. */
function longestUncutRun(samples: SwingSamples): [number, number] {
  const n = samples.height.length;
  const step = (a: number, b: number) =>
    Math.hypot(samples.x[b]! - samples.x[a]!, samples.height[b]! - samples.height[a]!) /
    (((samples.scale[a]! + samples.scale[b]!) / 2) || 1) /
    Math.max(1, samples.frame ? samples.frame[b]! - samples.frame[a]! : 1);
  const runStarts = [0];
  for (let p = 1; p < n; p++) {
    const jump = step(p - 1, p);
    const around = Math.max(p >= 2 ? step(p - 2, p - 1) : 0, p + 1 < n ? step(p, p + 1) : 0);
    if (jump >= CUT_MIN_JUMP && jump >= CUT_ISOLATION_RATIO * around) runStarts.push(p);
  }
  let best: [number, number] = [0, n - 1];
  let bestLength = -1;
  runStarts.forEach((runStart, k) => {
    const runEnd = (runStarts[k + 1] ?? n) - 1;
    if (runEnd - runStart > bestLength) {
      best = [runStart, runEnd];
      bestLength = runEnd - runStart;
    }
  });
  return best;
}

export function detectSwing(samples: SwingSamples): SwingEvents {
  const n = samples.height.length;
  if (n < 3) throw new Error(`detectSwing: need at least 3 detected frames, got ${n}`);
  const [start, end] = longestUncutRun(samples);
  if (start === 0 && end === n - 1) return detectSwingInRun(samples);
  const slice = (v: number[]) => v.slice(start, end + 1);
  const e = detectSwingInRun({ height: slice(samples.height), x: slice(samples.x), scale: slice(samples.scale), frame: samples.frame && slice(samples.frame) });
  return {
    address: e.address + start, top: e.top + start, impact: e.impact + start, finish: e.finish + start,
    followThroughPeak: e.followThroughPeak + start, addressFound: e.addressFound,
  };
}

function detectSwingInRun(samples: SwingSamples): SwingEvents {
  const n = samples.height.length;
  if (n < 3) throw new Error(`detectSwing: need at least 3 frames between cuts, got ${n}`);
  const s = smooth3(samples.height);
  const range = percentile(s, 0.95) - percentile(s, 0.05);
  const tolerance = PROMINENCE * range;

  // The downswing: of every descent from a peak to the bottom it walks to,
  // the fastest on average (drop per sample) among those spanning at least
  // half the clip's range. Average speed over the whole descent, not the
  // single steepest step: a one-frame spike is as steep as a downswing at
  // phone frame rates but not over the descent, and at high frame rates (or
  // with `smooth3` covering only a fraction of a real frame) the steepest
  // single step landed after impact on 3 of 12 organic clips re-timed at 3x.
  // Every candidate scales by the same factor with frame rate, so the choice
  // does not depend on it.
  let steepest = 1;
  let bestSpeed = -Infinity;
  for (let p = 0; p < n - 1; p++) {
    // p = 0 included: a clip that opens at the top of the backswing
    // (IMG_9731) starts its downswing on the first sample.
    if (!((p === 0 || s[p]! >= s[p - 1]!) && s[p]! > s[p + 1]!)) continue;
    const bottom = walkToExtremum(s, p, 1, false, tolerance);
    const peak = walkToExtremum(s, bottom, -1, true, tolerance);
    const drop = s[peak]! - s[bottom]!;
    if (bottom <= peak || drop < DOWNSWING_MIN_DROP_FRACTION * range) continue;
    const speed = drop / (bottom - peak);
    if (speed <= bestSpeed) continue;
    bestSpeed = speed;
    steepest = peak + 1;
    for (let q = peak + 2; q <= bottom; q++) if (s[q]! - s[q - 1]! < s[steepest]! - s[steepest - 1]!) steepest = q;
  }
  if (bestSpeed === -Infinity) {
    for (let p = 2; p < n; p++) if (s[p]! - s[p - 1]! < s[steepest]! - s[steepest - 1]!) steepest = p;
  }

  const lowest = walkToExtremum(s, steepest, 1, false, tolerance);
  let flatStart = lowest;
  let flatEnd = lowest;
  const flatLimit = s[lowest]! + IMPACT_FLAT_FRACTION * range;
  while (flatStart - 1 >= steepest && s[flatStart - 1]! <= flatLimit) flatStart--;
  while (flatEnd + 1 < n && s[flatEnd + 1]! <= flatLimit) flatEnd++;
  const impact = Math.round((flatStart + flatEnd) / 2);

  const top = walkToExtremum(s, steepest, -1, true, tolerance);
  const followThroughPeak = walkToExtremum(s, lowest, 1, true, tolerance);

  const lag = Math.max(1, Math.round((lowest - top) / TEMPO_DIVISOR));
  const rawSpeed = samples.height.map((_, p) => {
    if (p < lag) return 0;
    const dx = samples.x[p]! - samples.x[p - lag]!;
    const dy = samples.height[p]! - samples.height[p - lag]!;
    return Math.hypot(dx, dy) / (samples.scale[p]! || 1);
  });
  const speed = rawSpeed.map((_, p) => percentile(rawSpeed.slice(Math.max(0, p - 2 * lag), p + 2 * lag + 1), 0.5));
  const peakSpeed = percentile(speed.slice(top, followThroughPeak + 1), 0.9);

  let finish = followThroughPeak;
  const bottom = s[lowest]!;
  const rise = s[followThroughPeak]! - bottom;
  let reached = followThroughPeak;
  for (let p = lowest; p <= followThroughPeak; p++) {
    if (s[p]! >= bottom + FINISH_REACH_FRACTION * rise) { reached = p; break; }
  }
  for (let p = reached; p < n && s[p]! >= bottom + FINISH_FLOOR_FRACTION * rise; p++) {
    if (speed[p]! <= FINISH_SETTLE_FRACTION * peakSpeed) { finish = p; break; }
  }

  let preSwingLow = Infinity;
  for (let p = 0; p <= top; p++) preSwingLow = Math.min(preSwingLow, s[p]!);
  const lowLimit = preSwingLow + ADDRESS_LOW_FRACTION * (s[top]! - preSwingLow);
  const ceiling = preSwingLow + ADDRESS_CEILING_FRACTION * (s[top]! - preSwingLow);
  let handsLow = -1;
  for (let p = top; p >= 0; p--) if (s[p]! <= lowLimit) { handsLow = p; break; }
  let address = handsLow;
  if (handsLow >= 0) {
    for (let p = handsLow; p >= 0 && s[p]! <= ceiling; p--) {
      if (speed[p]! <= STILL_FRACTION * peakSpeed) { address = p; break; }
    }
  }
  // A golfer who waggles right up to the takeaway never goes still; the
  // last hands-low moment is still a real setup, so stillness is preferred,
  // not required. What IS required is hands-low time before the top that
  // isn't just the clip's first frame.
  // The hands at address hang about as low as they pass through impact; a
  // "lowest point before the top" that is nowhere near that level means the
  // clip started partway up the backswing.
  const handsWereLow = preSwingLow <= bottom + ADDRESS_CEILING_FRACTION * (s[top]! - bottom);
  const addressFound = handsLow > 0 && address < top && handsWereLow;

  // Not found collapses onto `top` on purpose: a skill that declares
  // validity.orderedPhases then rejects the attempt as incomplete, instead of
  // presenting a backswing frame as the setup.
  return { address: addressFound ? address : top, top, impact, finish, followThroughPeak, addressFound };
}

/** Builds SwingSamples straight from landmarks, for callers that run before
 * any skill's frame signals exist (laterality). Returns the frame index of
 * each sample alongside. */
export function swingSamplesFromFrames(frames: FrameLandmarks[]): { samples: SwingSamples; frameIdxs: number[] } {
  const samples: SwingSamples = { height: [], x: [], scale: [], frame: [] };
  const frameIdxs: number[] = [];
  frames.forEach((f, i) => {
    if (!f.detected || !f.image) return;
    const im = f.image;
    const sx = (im[L.LEFT_SHOULDER][0] + im[L.RIGHT_SHOULDER][0]) / 2;
    const sy = (im[L.LEFT_SHOULDER][1] + im[L.RIGHT_SHOULDER][1]) / 2;
    const hx = (im[L.LEFT_HIP][0] + im[L.RIGHT_HIP][0]) / 2;
    const hy = (im[L.LEFT_HIP][1] + im[L.RIGHT_HIP][1]) / 2;
    samples.height.push(1 - (im[L.LEFT_WRIST][1] + im[L.RIGHT_WRIST][1]) / 2);
    samples.x.push((im[L.LEFT_WRIST][0] + im[L.RIGHT_WRIST][0]) / 2);
    samples.scale.push(Math.hypot(sx - hx, sy - hy));
    samples.frame!.push(f.frameIdx);
    frameIdxs.push(i);
  });
  return { samples, frameIdxs };
}

/** Signed rotation (about radians) of the hands about the body's vertical
 * axis from the top of the backswing to the follow-through peak, from WORLD
 * landmarks. Positive for a right-handed swing, negative for a left-handed
 * one - see laterality.ts's `stance_handedness`.
 *
 * Measured as the area the hands sweep in the horizontal plane (sum of
 * prev x cur, the 2D cross product) divided by their mean squared radius -
 * for hands orbiting at a constant radius that is exactly the angle turned.
 * NOT a sum of per-frame angle changes: that was the first version, and on
 * a real tour clip (reference extraction iron-swing-20260827-ee07cc, Rory
 * McIlroy, right-handed) the hands pass within 1-2 cm of the vertical axis
 * mid-downswing, where the angle is meaningless - six frames there jumped
 * +-1.4 to 3.1 rad and flipped the total to -1.33, a confident LEFT. The
 * swept area weights each step by radius squared, so the same noise
 * contributes almost nothing (+4.11 on that clip).
 *
 * Uses no left/right landmark LABELS at all: the wrist centre and the hip-
 * centred world origin are both label-symmetric, so a pose model that
 * swaps left and right on a golfer seen from behind cannot flip the answer.
 * It reads the chirality of the motion itself, which only a mirrored video
 * (a selfie-camera recording) could reverse. A constant yaw rotation of the
 * world frame (canonicalize.ts) changes neither the areas nor the radii. */
export function swingRotation(frames: FrameLandmarks[], fromFrame: number, toFrame: number): number {
  let area = 0;
  let radiusSquaredSum = 0;
  let steps = 0;
  let previous: [number, number] | null = null;
  for (let i = fromFrame; i <= toFrame; i++) {
    const w = frames[i]?.world;
    if (!frames[i]?.detected || !w) continue;
    const x = (w[L.LEFT_WRIST][0] + w[L.RIGHT_WRIST][0]) / 2;
    const z = (w[L.LEFT_WRIST][2] + w[L.RIGHT_WRIST][2]) / 2;
    if (previous !== null) {
      area += previous[0] * z - previous[1] * x;
      radiusSquaredSum += x * x + z * z;
      steps++;
    }
    previous = [x, z];
  }
  if (steps === 0 || radiusSquaredSum === 0) return 0;
  return area / (radiusSquaredSum / steps);
}
