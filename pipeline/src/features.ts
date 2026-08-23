import type { FrameLandmarks, FrameFeatures, Side, Landmark } from './types';
import { elbowAngle, kneeAngle, elbowFlare, stanceWidthRatio, wristYImage } from './angles';
import * as Lm from './landmarks';

function visibilityOf(image: Landmark[], idx: number): number {
  return image[idx][3];
}

/** Minimum visibility among a set of image-space landmark indices - the
 * per-metric-group visibility confidence used both here (per-frame feature
 * extraction) and by measurements.ts's armVisibility/legVisibility/
 * stanceVisibility (metrics.ts's bestVisibleFrameNear). Exported rather than
 * duplicated so there is exactly one implementation of "min visibility over
 * a landmark set" (see measurements.ts's module doc). */
export function minVisibility(image: Landmark[], idxs: number[]): number {
  return Math.min(...idxs.map((idx) => visibilityOf(image, idx)));
}

/** Per-frame feature extraction, world-space only (except wristYImage - see
 * angles.ts). Frames with no detection map to null. */
export function extractFeatureSeries(frames: FrameLandmarks[], side: Side): (FrameFeatures | null)[] {
  return frames.map((fl) => {
    if (!fl.detected || !fl.world || !fl.image) return null;

    const [shoulder, elbowIdx, wrist] = side === 'right'
      ? [Lm.RIGHT_SHOULDER, Lm.RIGHT_ELBOW, Lm.RIGHT_WRIST]
      : [Lm.LEFT_SHOULDER, Lm.LEFT_ELBOW, Lm.LEFT_WRIST];
    const [hip, knee, ankle] = side === 'right'
      ? [Lm.RIGHT_HIP, Lm.RIGHT_KNEE, Lm.RIGHT_ANKLE]
      : [Lm.LEFT_HIP, Lm.LEFT_KNEE, Lm.LEFT_ANKLE];

    return {
      frameIdx: fl.frameIdx,
      timestampMs: fl.timestampMs,
      elbowAngle: elbowAngle(fl.world, side),
      kneeAngle: kneeAngle(fl.world, side),
      elbowFlare: elbowFlare(fl.world, side),
      stanceWidthRatio: stanceWidthRatio(fl.world),
      wristYImage: wristYImage(fl.image, side),
      armVisibility: minVisibility(fl.image, [shoulder, elbowIdx, wrist]),
      legVisibility: minVisibility(fl.image, [hip, knee, ankle]),
      stanceVisibility: minVisibility(fl.image, [Lm.LEFT_ANKLE, Lm.RIGHT_ANKLE, Lm.LEFT_SHOULDER, Lm.RIGHT_SHOULDER]),
    };
  });
}
