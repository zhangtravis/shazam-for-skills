// One-frame pose glitches: MediaPipe sometimes returns a single frame whose
// whole skeleton is wrong - on the phone forehands in test_vids (2026-09-18),
// 6 of 23 clips carry exactly one, at the top of the follow-through, where the
// model folds the body into a vertical line with the hips at the knees and
// recovers on the next frame. That frame then reads as a 1.4-2.1 torso-length
// body jump, which stroke.ts takes for an editing cut (splitting the clip in
// two), and any phase landing on it measures a body that was never there.
//
// Across 7,000+ frames of the real-clip fixtures (broadcast, phone, slow
// motion, clips with real cuts and left/right label swaps) no other frame
// matches, so the rule below only ever removes that failure.
import type { FrameLandmarks, Landmark } from './types';
import * as L from './landmarks';
import { BODY_JUMP_LANDMARKS, mirrorLandmark } from './measurements';

/** A glitch frame's body sits at least this far (torso lengths, median over
 * the body landmarks) from BOTH neighbours. Real motion stays under ~0.05 per
 * frame (measurements.ts `bodyJumpImage`); the glitches measured 0.58-2.07. */
const GLITCH_MIN_JUMP = 0.3;

/** ...while the two neighbours agree with each other to within this share of
 * the smaller of those two jumps. This is what separates a glitch from an
 * editing cut, which jumps and stays. */
const GLITCH_RETURN_RATIO = 0.5;

function torsoLength(image: Landmark[]): number {
  const sx = (image[L.LEFT_SHOULDER]![0] + image[L.RIGHT_SHOULDER]![0]) / 2;
  const sy = (image[L.LEFT_SHOULDER]![1] + image[L.RIGHT_SHOULDER]![1]) / 2;
  const hx = (image[L.LEFT_HIP]![0] + image[L.RIGHT_HIP]![0]) / 2;
  const hy = (image[L.LEFT_HIP]![1] + image[L.RIGHT_HIP]![1]) / 2;
  return Math.hypot(sx - hx, sy - hy) || 1e-6;
}

/** Median body-landmark displacement from `a` to `b`, in `torso` units. The
 * smaller of the straight and left/right-mirrored readings, as bodyJumpImage
 * does: a label swap moves every paired landmark but is not a jump. */
function bodyDistance(a: Landmark[], b: Landmark[], torso: number): number {
  const median = (pairedWith: (j: number) => number) => {
    const moves = BODY_JUMP_LANDMARKS
      .map((j) => Math.hypot(a[j]![0] - b[pairedWith(j)]![0], a[j]![1] - b[pairedWith(j)]![1]) / torso)
      .sort((x, y) => x - y);
    return moves[Math.floor(moves.length / 2)]!;
  };
  return Math.min(median((j) => j), median(mirrorLandmark));
}

/**
 * The same frames with every one-frame glitch marked `detected: false`.
 * Marked rather than removed, so frame indices and timestamps - which phases
 * and stills refer to - stay put, and every consumer already skips an
 * undetected frame. Distances are in the torso length of the frame BEFORE the
 * glitch, since the glitch frame's own torso is part of what is wrong.
 */
export function dropPoseGlitches(frames: FrameLandmarks[]): FrameLandmarks[] {
  const detected = frames.map((f, k) => (f.detected && f.image ? k : -1)).filter((k) => k >= 0);
  const glitches = new Set<number>();
  for (let d = 1; d < detected.length - 1; d++) {
    const prev = frames[detected[d - 1]!]!.image!;
    const here = frames[detected[d]!]!.image!;
    const next = frames[detected[d + 1]!]!.image!;
    const torso = torsoLength(prev);
    const away = bodyDistance(prev, here, torso);
    const back = bodyDistance(here, next, torso);
    if (away < GLITCH_MIN_JUMP || back < GLITCH_MIN_JUMP) continue;
    if (bodyDistance(prev, next, torso) < GLITCH_RETURN_RATIO * Math.min(away, back)) glitches.add(detected[d]!);
  }
  if (glitches.size === 0) return frames;
  return frames.map((f, k) => (glitches.has(k) ? ({ frameIdx: f.frameIdx, timestampMs: f.timestampMs, detected: false } as FrameLandmarks) : f));
}
