import type { FrameLandmarks, FrameFeatures, Side, Landmark, WorldLandmark } from './types';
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
 * Task 7 (#11 R6): kept ONLY as `extractFeatureSeries`'s fallback for the two
 * pre-refactor regression tests that predate the skill parameter and may
 * NOT be edited - `pipeline/test/keyEvents.test.ts` (direct 2-arg call) and,
 * transitively via `renderable.ts` -> `analyzeReferenceClip`,
 * `pipeline/test/keyEventsSmoothingBoundary.test.ts`. `analyzeAttempt.ts`
 * and `analyzeReferenceClip.ts` (pipeline/src) also still call this without
 * a skill - that is a pre-existing, already-flagged gap (Task 5's concern
 * (b): "to be deleted once renderable/analyzeAttempt/analyzeReferenceClip
 * pass a real skill"), NOT something Task 7's brief scoped in (its 5 named
 * call sites are all in devtools/scripts, none of them call
 * analyzeAttempt/analyzeReferenceClip). Widening those two functions'
 * signatures and rewiring every one of THEIR callers (workers, api,
 * devtools, scripts, app) is real, separate scope - see Task 7's report.
 * Every `name` intentionally equals its `fn` - unlike a real skill file's
 * `frameSignals` (e.g. basketball's `wristY` -> `wristYImage`), this
 * default has no display-name/measurement-key distinction to preserve,
 * only byte-identical output for those callers. NOT the primary path.
 * Exported ONLY so `pipeline/test/features.test.ts` can assert this array
 * agrees with `content/skills/basketball-free-throw.json`'s `frameSignals[]`
 * (see that test - a hand transcription with nothing checking it against the
 * skill file is exactly how `checkReleaseIsRaise` shipped silently broken,
 * fixed in the same change as this export).
 */
export const PROTECTED_TEST_DEFAULT_FRAME_SIGNALS: FrameSignalDecl[] = [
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
  skill: Pick<SkillDefinition, 'frameSignals'> = { frameSignals: PROTECTED_TEST_DEFAULT_FRAME_SIGNALS },
): (FrameFeatures | null)[] {
  // Sequential, not `.map`, because a velocity-style measurement (wristSpeed)
  // needs the previous DETECTED frame's world landmarks and the true elapsed
  // time since it - which may span more than one array index if a frame in
  // between went undetected. `prev` tracks the last detection seen so far;
  // an undetected frame leaves it unchanged, so the NEXT detection compares
  // against the last real one and dtSeconds widens accordingly, rather than
  // comparing against a null/missing neighbour or understating the gap.
  let prev: { world: WorldLandmark[]; image: Landmark[]; timestampMs: number } | null = null;
  const out: (FrameFeatures | null)[] = [];
  for (const fl of frames) {
    if (!fl.detected || !fl.world || !fl.image) {
      out.push(null);
      continue;
    }

    const dtSeconds = prev ? (fl.timestampMs - prev.timestampMs) / 1000 : 0;
    const values: Record<string, number> = {};
    for (const decl of skill.frameSignals) {
      const measure = resolveMeasurement(decl.fn);
      values[decl.name] = measure({
        world: fl.world,
        image: fl.image,
        side,
        params: decl.params ?? {},
        prevWorld: prev ? prev.world : null,
        prevImage: prev ? prev.image : null,
        dtSeconds,
      });
    }

    prev = { world: fl.world, image: fl.image, timestampMs: fl.timestampMs };
    out.push({ frameIdx: fl.frameIdx, timestampMs: fl.timestampMs, values });
  }
  return out;
}
