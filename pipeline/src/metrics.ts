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

/** Median of `signal` over the frames within `radius` of `center` whose
 * `visibility` clears MIN_VISIBILITY - see MetricDecl.sampleRadiusSeconds.
 * `center` itself is always a candidate (bestVisibleFrameNear already chose
 * it as the best-tracked frame nearby), so the median is never empty. */
function medianAround(features: (FrameFeatures | null)[], center: number, radius: number, signal: string, visibility: string): number {
  const values: number[] = [features[center]!.values[signal]!];
  for (let k = center - radius; k <= center + radius; k++) {
    const f = features[k];
    if (k === center || !f || f.values[visibility]! < MIN_VISIBILITY) continue;
    values.push(f.values[signal]!);
  }
  values.sort((a, b) => a - b);
  const mid = Math.floor(values.length / 2);
  return values.length % 2 ? values[mid]! : (values[mid - 1]! + values[mid]!) / 2;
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
  direction: 'above' | 'below' = 'above',
): number {
  const releaseY = features[releaseFrame]!.values[signal];
  const threshold = direction === 'above' ? releaseY + dropMargin : releaseY - dropMargin;
  let count = 0;
  for (let i = releaseFrame; i < features.length; i++) {
    const f = features[i];
    if (!f) break;
    const v = f.values[signal];
    if (direction === 'above' ? v > threshold : v < threshold) break;
    count++;
  }
  return count / fps;
}

/**
 * Task 7 (#11 R6): kept ONLY as `computePhaseMetrics`'s fallback for the two
 * pre-refactor regression tests that predate the skill parameter and may
 * NOT be edited - `pipeline/test/keyEvents.test.ts` (direct calls) and,
 * transitively via `renderable.ts` -> `analyzeReferenceClip`,
 * `pipeline/test/keyEventsSmoothingBoundary.test.ts`. `analyzeAttempt.ts`
 * and `analyzeReferenceClip.ts` (pipeline/src) also still call this
 * without a skill - that is a pre-existing, already-flagged gap (Task 5's
 * concern (b): "to be deleted once renderable/analyzeAttempt/
 * analyzeReferenceClip pass a real skill"), NOT something Task 7's brief
 * scoped in (its 5 named call sites are all in devtools/scripts, none of
 * them call analyzeAttempt/analyzeReferenceClip). Widening those two
 * functions' signatures and rewiring every one of THEIR callers
 * (workers, api, devtools, scripts, app) is real, separate scope - see
 * Task 7's report. Tolerances copied verbatim from
 * `content/skills/basketball-free-throw.json` for fidelity, though
 * `computePhaseMetrics` itself never reads `.tolerance` - only
 * `diff.ts`/`reference-bands` do, from a caller-supplied
 * `MetricToleranceProfile`. NOT the primary path: a caller that passes a
 * real skill bypasses this entirely.
 *
 * Exported ONLY so `pipeline/test/metrics.test.ts` can assert this array
 * agrees with `content/skills/basketball-free-throw.json`'s `metrics[]`
 * (signal/visibility names normalized through each side's `frameSignals[]`,
 * same reasoning as keyEvents.ts's PROTECTED_TEST_DEFAULT_PHASES). Structural
 * comparison, not behavioural - a behavioural test can pass on a corrupted
 * tolerance block if nothing downstream of it actually asserts a value that
 * tolerance would reject.
 */
export const PROTECTED_TEST_DEFAULT_METRICS: MetricDecl[] = [
  { name: 'elbowAngle', label: 'Elbow angle', unit: 'deg', whyItMatters: "The shooting elbow's angle at setup sets where the ball starts its path. Too open and the shot becomes a push from the chest; too closed and there is no room left to extend through the ball.", phase: 'setup', signal: 'elbowAngle', visibility: 'armVisibility', tolerance: { tolerance: 10, ceiling: 25, min: 0, max: 180 } },
  { name: 'stanceWidthRatio', label: 'Stance width vs shoulders', unit: 'ratio', whyItMatters: 'Stance width is what the whole shot balances on. Too narrow and the body sways to find stability mid-shot; too wide and the legs cannot drive straight up, so power comes from the arms instead.', phase: 'setup', signal: 'stanceWidthRatio', visibility: 'stanceVisibility', tolerance: { tolerance: 0.15, ceiling: 0.35, min: 0 } },
  { name: 'kneeBend', label: 'Knee bend', unit: 'deg', whyItMatters: "The dip is where a free throw's power comes from. Too shallow and the arms have to supply the distance, which is what makes a shot flat and short; too deep and the rhythm lengthens and timing drifts between attempts.", phase: 'dip', signal: 'kneeAngle', visibility: 'legVisibility', tolerance: { tolerance: 10, ceiling: 25, min: 0, max: 180 } },
  { name: 'elbowFlare', label: 'Elbow flare from vertical', unit: 'deg', whyItMatters: 'An elbow that drifts away from the body at release sends the ball across the target line rather than along it. That turns a miss into a left or right miss, which is far harder to correct by feel than a short one.', phase: 'release', signal: 'elbowFlare', visibility: 'armVisibility', tolerance: { tolerance: 5, ceiling: 12, min: 0, max: 180 } },
  { name: 'releaseElbowExtension', label: 'Elbow extension', unit: 'deg', whyItMatters: "Full extension at release is what puts the last of the arm's speed into the ball and lets the wrist finish the same way each time. Stopping short leaves the shot's distance to be made up by the shoulder, which varies attempt to attempt.", phase: 'release', signal: 'elbowAngle', visibility: 'armVisibility', tolerance: { tolerance: 8, ceiling: 20, min: 0, max: 180 } },
  { name: 'followThroughHold', label: 'Follow-through hold', unit: 's', whyItMatters: 'Holding the follow-through is not decoration; it is the evidence that nothing pulled away early. A hand that drops immediately usually means the release was being steered rather than let go.', phase: 'followThrough', signal: 'wristYImage', holdFrom: 'release', tolerance: { tolerance: 0.15, ceiling: 0.35, min: 0 } },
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
 * bypasses the visibility search entirely, taking the metric's declared
 * `holdFrom` phase frame directly via `followThroughHoldSeconds` - it has no
 * single "moment" to sample, only a duration measured forward from a phase.
 * `holdFrom` is per-metric, not hardcoded to "release" - a skill without a
 * release phase (e.g. golf) can still declare a hold metric.
 *
 * A metric with `baselinePhase` set is a two-phase DIFFERENCE
 * (`signal(phase) - signal(baselinePhase)`, optionally divided by
 * `normalizeBy` read at `baselinePhase`) rather than a single-frame reading,
 * and reads both phase frames directly - it does not call
 * `bestVisibleFrameNear`, since there is no single "best nearby frame" for a
 * displacement between two named moments.
 */
export function computePhaseMetrics(
  features: (FrameFeatures | null)[],
  phases: Phases,
  fps: number,
  skill: Pick<SkillDefinition, 'metrics'> = { metrics: PROTECTED_TEST_DEFAULT_METRICS },
): Metrics {
  const result: Metrics = {};

  for (const m of skill.metrics) {
    if (m.measurableWhen) {
      const gateFrame = phases[m.measurableWhen.phase];
      const gateValue = gateFrame === undefined ? undefined : features[gateFrame]?.values[m.measurableWhen.signal];
      if (gateValue === undefined || gateValue < m.measurableWhen.min) continue;
    }
    if (m.unit === 's') {
      if (!m.holdFrom) {
        throw new Error(`computePhaseMetrics: metric "${m.name}" has unit "s" but no "holdFrom" phase declared`);
      }
      const from = phases[m.holdFrom];
      if (from === undefined) {
        throw new Error(`computePhaseMetrics: metric "${m.name}" declares holdFrom "${m.holdFrom}", which is not a phase this skill resolved`);
      }
      result[m.name] = { phase: m.phase, value: followThroughHoldSeconds(features, from, fps, m.signal, undefined, m.holdDirection ?? 'above') };
      continue;
    }

    const phaseFrame = phases[m.phase];

    if (m.baselinePhase) {
      // Deliberately no bestVisibleFrameNear recovery here (see MetricDecl.
      // visibility's own doc comment) - a displacement between two named
      // moments has no single "best nearby frame" to substitute. Currently
      // safe in practice too: every skill with a baselinePhase metric (golf)
      // resolves both its phases via idxs-constrained strategies, never
      // fixed_offset_after, so phases[m.phase]/[m.baselinePhase] are always
      // an actually-detected frame already - this throw is a real invariant
      // check, not a live gap, unlike the single-phase case below.
      const baseFrame = phases[m.baselinePhase];
      if (!features[phaseFrame] || baseFrame === undefined || !features[baseFrame]) {
        throw new Error(`computePhaseMetrics: metric "${m.name}" declares baselinePhase "${m.baselinePhase}", which is not a resolved phase with detected landmarks`);
      }
      const delta = features[phaseFrame]!.values[m.signal]! - features[baseFrame]!.values[m.signal]!;
      let value = delta;
      if (m.normalizeBy) {
        const scale = features[baseFrame]!.values[m.normalizeBy];
        if (scale === undefined || scale === 0) {
          throw new Error(`computePhaseMetrics: metric "${m.name}" normalizeBy "${m.normalizeBy}" was ${scale} at phase "${m.baselinePhase}"`);
        }
        value = delta / scale;
      }
      result[m.name] = { phase: m.phase, value };
      continue;
    }

    // `bestVisibleFrameNear` already treats a null target frame exactly like
    // a target with the worst possible visibility (see its own doc comment)
    // and searches outward regardless - so it must run BEFORE any "is this
    // frame detected" check, not after, or it never gets the chance to do
    // the one thing it exists for. Only genuinely give up (throw) if the
    // search comes back empty-handed too - a gap wider than
    // VISIBILITY_SEARCH_RADIUS around a key phase is a real, rarer failure,
    // not the common one-frame dropout this search recovers from.
    const idx = bestVisibleFrameNear(features, phaseFrame, m.visibility!);
    if (!features[idx]) {
      throw new Error(`computePhaseMetrics: phase "${m.phase}" (frame ${phaseFrame}) has no detected landmarks within ${VISIBILITY_SEARCH_RADIUS} frames`);
    }
    const value = m.sampleRadiusSeconds === undefined
      ? features[idx]!.values[m.signal]!
      : medianAround(features, idx, Math.max(1, Math.round(m.sampleRadiusSeconds * fps)), m.signal, m.visibility!);
    result[m.name] = { phase: m.phase, value };
  }

  return result;
}
