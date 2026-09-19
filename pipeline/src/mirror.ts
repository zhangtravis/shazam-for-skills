import type { FrameLandmarks, Landmark, WorldLandmark } from './types';

/**
 * Left<->right index pairs for MediaPipe Pose's full 33-point topology (see
 * `landmarks.ts`'s doc comment - only 12 of these 33 have named constants,
 * because that's all any metric/signal currently reads by name, but a
 * correct mirror has to move EVERY point to its anatomical opposite, not
 * just the ones this codebase happens to use today. Index 0 (nose) has no
 * pair and is left in place. Order: eye_inner, eye, eye_outer, ear,
 * mouth, shoulder, elbow, wrist, pinky, index, thumb, hip, knee, ankle,
 * heel, foot_index - the standard, publicly documented ordering.
 */
const MIRROR_PAIRS: [number, number][] = [
  [1, 4],
  [2, 5],
  [3, 6],
  [7, 8],
  [9, 10],
  [11, 12],
  [13, 14],
  [15, 16],
  [17, 18],
  [19, 20],
  [21, 22],
  [23, 24],
  [25, 26],
  [27, 28],
  [29, 30],
  [31, 32],
];

export function swapPairs<T>(points: T[]): T[] {
  const out = points.slice();
  for (const [a, b] of MIRROR_PAIRS) {
    if (a < out.length && b < out.length) {
      const tmp = out[a];
      out[a] = out[b];
      out[b] = tmp;
    }
  }
  return out;
}

/**
 * Mirrors one frame's landmarks left-for-right: reflects the lateral axis,
 * then swaps each landmark into its anatomical opposite's slot (reflecting
 * without swapping would leave the left wrist's data sitting at the left
 * wrist's index, just with an inverted x - anatomically it's now where the
 * right wrist should be). A right-handed shooter's clip, mirrored, is a
 * left-handed shooter's clip BY CONSTRUCTION - real MediaPipe tracking
 * noise and all, with no manual labelling required. See GitHub issue #37:
 * this is what makes it possible to test a laterality signal against
 * "known handedness" fixtures without hand-labelling anything beyond the
 * original clip's own (already-established) side.
 *
 * World-x is reflected by negation - world landmarks are roughly
 * hip-centered (see types.ts), so `-x` is the correct mirror. Image-x is
 * reflected as `1 - x`, not `-x` - image landmarks are normalized to
 * [0, 1] (see types.ts), so negation would produce an out-of-range
 * coordinate. Neither choice affects any signal in `laterality.ts` today
 * (they read world x/y/z and image visibility, never image x/y), but this
 * function is declared reusable beyond that one use, so it stays a
 * geometrically honest mirror rather than a shortcut that only happens to
 * work for today's callers.
 *
 * Y, z, and visibility are untouched - mirroring is reflection across the
 * lateral axis only.
 */
export function mirrorFrame(frame: FrameLandmarks): FrameLandmarks {
  return {
    ...frame,
    image: frame.image ? swapPairs(frame.image.map((p): Landmark => [1 - p[0], p[1], p[2], p[3]])) : frame.image,
    world: frame.world ? swapPairs(frame.world.map((p): WorldLandmark => [-p[0], p[1], p[2]])) : frame.world,
  };
}

/** Mirrors every frame in a clip - see `mirrorFrame`. */
export function mirrorFrames(frames: FrameLandmarks[]): FrameLandmarks[] {
  return frames.map(mirrorFrame);
}
