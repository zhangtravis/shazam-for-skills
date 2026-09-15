import type { FrameLandmarks } from './types';

/**
 * Decimal places every landmark coordinate is stored and analyzed at.
 *
 * MediaPipe computes in 32-bit floats but hands them over as doubles, so each
 * value serialized as 16-17 digits of which about 7 mean anything. Measured
 * across all 29 real-clip fixtures (2026-09-15): 4 places cuts the JSON by
 * 54% and the stored JSONB by 68%, with zero changes to any phase frame,
 * side, validity verdict or in-band flag, and at most 0.037 on any metric.
 * 3 places moved phase frames on 4 clips, so it is too coarse. 1e-4 is about
 * 0.2 px across a 1920 px frame and 0.1 mm of world space - below MediaPipe's
 * own frame-to-frame jitter.
 */
export const LANDMARK_DECIMALS = 4;

const SCALE = 10 ** LANDMARK_DECIMALS;

function round(value: number): number {
  return Math.round(value * SCALE) / SCALE;
}

/**
 * Rounds every image and world coordinate to `LANDMARK_DECIMALS`.
 *
 * Idempotent, so every boundary that accepts landmarks can apply it without
 * knowing whether a caller already did: the app right after extraction (so
 * its own analysis sees the same numbers the server will), `api/` before it
 * re-derives an attempt, and the store before anything is persisted.
 */
export function quantizeLandmarks(frames: FrameLandmarks[]): FrameLandmarks[] {
  return frames.map((frame) => ({
    ...frame,
    ...(frame.image && { image: frame.image.map(([x, y, z, visibility]) => [round(x), round(y), round(z), round(visibility)]) }),
    ...(frame.world && { world: frame.world.map(([x, y, z]) => [round(x), round(y), round(z)]) }),
  }));
}
