import type { FrameFeatures, Phases, Metrics } from './types';
import type { SkillDefinition, MetricDecl } from './skill';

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

/**
 * Returns the frame index nearest to `targetIdx` whose relevant-joint
 * visibility (the declared frame signal named `key`, e.g. "armVisibility")
 * clears MIN_VISIBILITY, searching outward frame-by-frame (closest first) up
 * to VISIBILITY_SEARCH_RADIUS. Falls back to whichever candidate had the
 * best visibility if none clears the bar, rather than failing outright - a
 * slightly-uncertain reading beats none, and the caller isn't blocked by a
 * single bad frame surrounded by good ones.
 */
function bestVisibleFrameNear(
  features: (FrameFeatures | null)[],
  targetIdx: number,
  key: string,
  radius = VISIBILITY_SEARCH_RADIUS,
): number {
  const visibilityOf = (f: FrameFeatures) => f.values[key];
  const target = features[targetIdx];
  if (target && visibilityOf(target) >= MIN_VISIBILITY) return targetIdx;

  let bestIdx = targetIdx;
  let bestVisibility = target ? visibilityOf(target) : -Infinity;

  for (let offset = 1; offset <= radius; offset++) {
    for (const idx of [targetIdx - offset, targetIdx + offset]) {
      const f = features[idx];
      if (!f) continue;
      const v = visibilityOf(f);
      if (v > bestVisibility) {
        bestVisibility = v;
        bestIdx = idx;
      }
      if (bestVisibility >= MIN_VISIBILITY) return bestIdx;
    }
  }
  return bestIdx;
}

/** Approximate: seconds the wrist stays within dropMargin (normalized
 * image-y) of its release-frame height before dropping below that. `signal`
 * names which declared frame signal carries wrist height - the metric's own
 * `MetricDecl.signal` (basketball: "wristY" from a real skill, "wristYImage"
 * from `computePhaseMetrics`'s pre-Task-5 default), so this stays correct
 * for whichever skill/default called it rather than hardcoding one name. */
export function followThroughHoldSeconds(
  features: (FrameFeatures | null)[],
  releaseFrame: number,
  fps: number,
  signal: string,
  dropMargin = 0.05,
): number {
  const releaseY = features[releaseFrame]!.values[signal];
  const threshold = releaseY + dropMargin;
  let count = 0;
  for (let i = releaseFrame; i < features.length; i++) {
    const f = features[i];
    if (!f || f.values[signal] > threshold) break;
    count++;
  }
  return count / fps;
}

/**
 * Pre-Task-5 default, kept ONLY as `computePhaseMetrics`'s fallback for
 * callers that don't pass a skill: `analyzeAttempt.ts` and
 * `analyzeReferenceClip.ts` both still call it without one, and several
 * pipeline tests do too. Tolerances copied verbatim from
 * `content/skills/basketball-free-throw.json` for fidelity, though
 * `computePhaseMetrics` itself never reads `.tolerance` - only
 * `diff.ts`/`reference-bands` do, from a caller-supplied
 * `MetricToleranceProfile`. NOT exported, NOT the primary path: a caller
 * that passes a real skill bypasses this entirely.
 */
const LEGACY_DEFAULT_METRICS: MetricDecl[] = [
  { name: 'elbowAngle', label: 'Elbow angle', unit: 'deg', phase: 'setup', signal: 'elbowAngle', visibility: 'armVisibility', tolerance: { tolerance: 10, ceiling: 25, min: 0, max: 180 } },
  { name: 'stanceWidthRatio', label: 'Stance width vs shoulders', unit: 'ratio', phase: 'setup', signal: 'stanceWidthRatio', visibility: 'stanceVisibility', tolerance: { tolerance: 0.15, ceiling: 0.35, min: 0 } },
  { name: 'kneeBend', label: 'Knee bend', unit: 'deg', phase: 'dip', signal: 'kneeAngle', visibility: 'legVisibility', tolerance: { tolerance: 10, ceiling: 25, min: 0, max: 180 } },
  { name: 'elbowFlare', label: 'Elbow flare from vertical', unit: 'deg', phase: 'release', signal: 'elbowFlare', visibility: 'armVisibility', tolerance: { tolerance: 5, ceiling: 12, min: 0, max: 180 } },
  { name: 'releaseElbowExtension', label: 'Elbow extension', unit: 'deg', phase: 'release', signal: 'elbowAngle', visibility: 'armVisibility', tolerance: { tolerance: 8, ceiling: 20, min: 0, max: 180 } },
  { name: 'followThroughHold', label: 'Follow-through hold', unit: 's', phase: 'followThrough', signal: 'wristYImage', tolerance: { tolerance: 0.15, ceiling: 0.35, min: 0 } },
];

/**
 * Walks `skill.metrics`, each built from the per-frame features at (or, when
 * visibility is poor, very near) its declared phase's frame index. Each
 * metric independently searches for its own best-visible nearby frame using
 * the visibility signal it actually depends on (`MetricDecl.visibility`) -
 * e.g. basketball's elbowAngle and stanceWidthRatio are both nominally
 * "setup" metrics but can legitimately be read from slightly different
 * frames if one's joints are briefly occluded and the other's aren't.
 *
 * `unit === 's'` (basketball: followThroughHold) is a special case that
 * bypasses the visibility search entirely, taking the release frame
 * directly via `followThroughHoldSeconds` - it has no single "moment" to
 * sample, only a duration measured forward from release.
 */
export function computePhaseMetrics(
  features: (FrameFeatures | null)[],
  phases: Phases,
  fps: number,
  skill: Pick<SkillDefinition, 'metrics'> = { metrics: LEGACY_DEFAULT_METRICS },
): Metrics {
  const result: Metrics = {};

  for (const m of skill.metrics) {
    if (m.unit === 's') {
      result[m.name] = { phase: m.phase, value: followThroughHoldSeconds(features, phases.release, fps, m.signal) };
      continue;
    }

    const phaseFrame = phases[m.phase];
    if (!features[phaseFrame]) {
      throw new Error(`computePhaseMetrics: phase "${m.phase}" (frame ${phaseFrame}) has no detected landmarks`);
    }

    const idx = bestVisibleFrameNear(features, phaseFrame, m.visibility!);
    result[m.name] = { phase: m.phase, value: features[idx]!.values[m.signal] };
  }

  return result;
}
