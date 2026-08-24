import type { FrameLandmarks, FrameFeatures, Side, Landmark } from './types';
import type { SkillDefinition, FrameSignalDecl } from './skill';
import { resolveMeasurement } from './measurements';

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

/**
 * Pre-Task-5 default, kept ONLY as `extractFeatureSeries`'s fallback for
 * callers that don't pass a skill - `renderable.ts`'s `deriveRenderableClip`
 * (which every one of `analyzeAttempt`/`analyzeReferenceClip` still calls
 * without one) and a couple of pre-refactor pipeline tests
 * (`keyEvents.test.ts`, `validity.test.ts`) that predate the skill
 * parameter. Every `name` intentionally equals its `fn` - unlike a real
 * skill file's `frameSignals` (e.g. basketball's `wristY` -> `wristYImage`),
 * this default has no display-name/measurement-key distinction to preserve,
 * only byte-identical output. NOT exported, NOT the primary path: a caller
 * that passes a real skill (golden.test.ts, eventually every runtime path)
 * bypasses this entirely.
 */
const LEGACY_DEFAULT_FRAME_SIGNALS: FrameSignalDecl[] = [
  { name: 'elbowAngle', fn: 'elbowAngle' },
  { name: 'kneeAngle', fn: 'kneeAngle' },
  { name: 'elbowFlare', fn: 'elbowFlare' },
  { name: 'stanceWidthRatio', fn: 'stanceWidthRatio' },
  { name: 'wristYImage', fn: 'wristYImage' },
  { name: 'armVisibility', fn: 'armVisibility' },
  { name: 'legVisibility', fn: 'legVisibility' },
  { name: 'stanceVisibility', fn: 'stanceVisibility' },
];

/** Per-frame feature extraction, world-space only (except wristYImage - see
 * angles.ts). Frames with no detection map to null. One entry in `values`
 * per `skill.frameSignals`, computed via `resolveMeasurement` - see
 * measurements.ts. `side` selects which limb's landmarks each measurement
 * function reads; every MEASUREMENTS entry already branches on it. */
export function extractFeatureSeries(
  frames: FrameLandmarks[],
  side: Side,
  skill: Pick<SkillDefinition, 'frameSignals'> = { frameSignals: LEGACY_DEFAULT_FRAME_SIGNALS },
): (FrameFeatures | null)[] {
  return frames.map((fl) => {
    if (!fl.detected || !fl.world || !fl.image) return null;

    const values: Record<string, number> = {};
    for (const decl of skill.frameSignals) {
      const measure = resolveMeasurement(decl.fn);
      values[decl.name] = measure({ world: fl.world, image: fl.image, side, params: decl.params ?? {} });
    }

    return { frameIdx: fl.frameIdx, timestampMs: fl.timestampMs, values };
  });
}
