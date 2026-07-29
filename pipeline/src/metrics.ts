import type { FrameFeatures, Phases, ContractMetrics } from './types';

/** Below this, a joint's tracking is unreliable enough that a nearby frame
 * should be preferred if one is available - occlusion, motion blur (most
 * common right at release), or poor lighting. Curated reference clips
 * rarely trip this; user footage will far more often. */
const MIN_VISIBILITY = 0.5;

/** How many frames on either side of the detected phase index to search for
 * a better-tracked frame. Kept small (a fraction of a second at typical
 * frame rates) so the substitute frame still represents essentially the
 * same moment in the motion, not a different phase. */
const VISIBILITY_SEARCH_RADIUS = 3;

type VisibilityKey = 'armVisibility' | 'legVisibility' | 'stanceVisibility';

/**
 * Returns the frame index nearest to `targetIdx` whose relevant-joint
 * visibility clears MIN_VISIBILITY, searching outward frame-by-frame
 * (closest first) up to VISIBILITY_SEARCH_RADIUS. Falls back to whichever
 * candidate had the best visibility if none clears the bar, rather than
 * failing outright - a slightly-uncertain reading beats none, and the
 * caller isn't blocked by a single bad frame surrounded by good ones.
 */
function bestVisibleFrameNear(
  features: (FrameFeatures | null)[],
  targetIdx: number,
  key: VisibilityKey,
  radius = VISIBILITY_SEARCH_RADIUS,
): number {
  const target = features[targetIdx];
  if (target && target[key] >= MIN_VISIBILITY) return targetIdx;

  let bestIdx = targetIdx;
  let bestVisibility = target ? target[key] : -Infinity;

  for (let offset = 1; offset <= radius; offset++) {
    for (const idx of [targetIdx - offset, targetIdx + offset]) {
      const f = features[idx];
      if (!f) continue;
      if (f[key] > bestVisibility) {
        bestVisibility = f[key];
        bestIdx = idx;
      }
      if (bestVisibility >= MIN_VISIBILITY) return bestIdx;
    }
  }
  return bestIdx;
}

/** Approximate: seconds the wrist stays within dropMargin (normalized
 * image-y) of its release-frame height before dropping below that. */
export function followThroughHoldSeconds(
  features: (FrameFeatures | null)[],
  releaseFrame: number,
  fps: number,
  dropMargin = 0.05,
): number {
  const releaseY = features[releaseFrame]!.wristYImage;
  const threshold = releaseY + dropMargin;
  let count = 0;
  for (let i = releaseFrame; i < features.length; i++) {
    const f = features[i];
    if (!f || f.wristYImage > threshold) break;
    count++;
  }
  return count / fps;
}

/**
 * The six contract-level metrics, each tied to a specific phase - built
 * from the per-frame features at (or, when visibility is poor, very near)
 * each phase's frame index. Each metric independently searches for its own
 * best-visible nearby frame using the visibility group it actually depends
 * on - e.g. elbowAngle and stanceWidthRatio are both nominally "setup"
 * metrics but can legitimately be read from slightly different frames if
 * one's joints are briefly occluded and the other's aren't.
 */
export function computePhaseMetrics(
  features: (FrameFeatures | null)[],
  phases: Phases,
  fps: number,
): ContractMetrics {
  const setup = features[phases.setup];
  const dip = features[phases.dip];
  const release = features[phases.release];
  if (!setup || !dip || !release) {
    throw new Error('computePhaseMetrics: a phase frame has no detected landmarks');
  }

  const elbowAngleIdx = bestVisibleFrameNear(features, phases.setup, 'armVisibility');
  const stanceIdx = bestVisibleFrameNear(features, phases.setup, 'stanceVisibility');
  const kneeIdx = bestVisibleFrameNear(features, phases.dip, 'legVisibility');
  const releaseIdx = bestVisibleFrameNear(features, phases.release, 'armVisibility');

  return {
    elbowAngle: { phase: 'setup', value: features[elbowAngleIdx]!.elbowAngle },
    stanceWidthRatio: { phase: 'setup', value: features[stanceIdx]!.stanceWidthRatio },
    kneeBend: { phase: 'dip', value: features[kneeIdx]!.kneeAngle },
    elbowFlare: { phase: 'release', value: features[releaseIdx]!.elbowFlare },
    releaseElbowExtension: { phase: 'release', value: features[releaseIdx]!.elbowAngle },
    followThroughHold: { phase: 'followThrough', value: followThroughHoldSeconds(features, phases.release, fps) },
  };
}
