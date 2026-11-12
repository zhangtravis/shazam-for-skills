import type { ObjectTracks } from './tracks';
import type { FrameLandmarks, ContractMetrics, Side, Phases, FrameFeatures } from './types';
import { deriveRenderableClip } from './renderable';
import { computePhaseMetrics } from './metrics';
import type { LateralityConfig, LateralityMargin } from './laterality';
import type { SkillDefinition } from './skill';
import { motionFrames, shoulderOrderImage } from './validity';

/**
 * Everything derived from ONE curated reference clip. Every reference clip
 * for a skill gets analyzed this way; each clip whose `lateralityConfident`
 * is true contributes its `metrics` to that skill's single tolerance
 * profile (see `diff.ts`'s `buildToleranceProfile`) - a caller MUST filter
 * on that field before aggregating, an unconfident clip's `metrics` may be
 * measuring the wrong arm entirely (see docs/PIPELINE.md §4.2). There is no
 * per-clip "representative" selection or per-camera-angle grouping; this is
 * the offline, no-latency-pressure counterpart to `analyzeAttempt`, and
 * deliberately returns the exact same shape (`side`, `fps`, `phases`,
 * `features`, `metrics`, `canonicalYawDegrees`) so reference and attempt
 * data are trivially comparable - see docs/ARCHITECTURE.md.
 */
export interface ReferenceClipAnalysis {
  side: Side;
  fps: number;
  phases: Phases;
  features: (FrameFeatures | null)[];
  metrics: ContractMetrics;
  canonicalYawDegrees: number;
  lateralityConfident: boolean;
  lateralityMargin: LateralityMargin;
}

/**
 * Stage-by-stage analysis of a single reference clip's raw landmarks.
 *
 * A. Derive canonical-frame side/fps/phases/features via
 *    `deriveRenderableClip` - the SAME reconciliation function every
 *    renderer and every write path uses (see docs/ARCHITECTURE.md
 *    "Reconciled pipeline output"). A reference clip and a user attempt can
 *    never disagree about what "side" or "phases" means for otherwise-
 *    identical landmark data, because it's the same code computing both.
 * B. Collapse the per-frame feature series to the six contract-level
 *    metrics, one value per phase.
 */
export function analyzeReferenceClip(
  frames: FrameLandmarks[],
  lateralityConfig: LateralityConfig,
  skill?: Pick<SkillDefinition, 'frameSignals' | 'phases' | 'metrics'> & Partial<Pick<SkillDefinition, 'validity'>>,
  options?: { objects?: ObjectTracks },
): ReferenceClipAnalysis {
  const { side, fps, phases, features, canonicalYawDegrees, lateralityConfident, lateralityMargin } = deriveRenderableClip(
    frames,
    lateralityConfig,
    skill,
    options,
  );
  const metrics = measurableOnly(computePhaseMetrics(features, phases, fps, skill), frames, phases, skill);
  return { side, fps, phases, features, metrics, canonicalYawDegrees, lateralityConfident, lateralityMargin };
}

/**
 * A reference clip is never re-prompted, so the validity gates that reject a
 * live attempt (validity.ts) instead decide which of its metrics may define
 * the band. Two cases, both measured on the tennis reference set
 * (2026-09-15), where 4 of 5 forehand clips fail one of them:
 *
 * - A skill declaring `validity.orderedPhases` has its detector collapse a
 *   phase the clip doesn't contain onto the next one (stroke.ts, swing.ts).
 *   A metric read at that phase is read at the wrong moment - a clip that
 *   opens mid-backswing has no ready stance to measure - so it is dropped.
 *   The earlier of two coinciding phases is the missing one; every metric
 *   at the phases that ARE there (contact, on those same clips) is kept.
 * - A skill declaring `validity.facingCamera` gets nothing from a clip filmed
 *   from behind: its key events are unreliable from that side.
 *
 * A clip left with no metrics contributes nothing to `buildToleranceProfile`.
 */
function measurableOnly(
  metrics: ContractMetrics,
  frames: FrameLandmarks[],
  phases: Phases,
  skill?: Partial<Pick<SkillDefinition, 'validity' | 'metrics'>>,
): ContractMetrics {
  if (!skill?.validity) return metrics;
  if (skill.validity.facingCamera && shoulderOrderImage(motionFrames(frames, phases, skill.validity.orderedPhases)) > 0) return {} as ContractMetrics;
  const ordered = skill.validity.orderedPhases;
  if (!ordered) return metrics;
  const missing = new Set<string>();
  for (let k = 0; k < ordered.length - 1; k++) {
    if (phases[ordered[k]!]! >= phases[ordered[k + 1]!]!) missing.add(ordered[k]!);
  }
  // Every phase on one frame: nothing in the clip was found at all.
  if (ordered.every((name) => phases[name] === phases[ordered[0]!])) ordered.forEach((name) => missing.add(name));
  if (missing.size === 0) return metrics;
  const kept = {} as ContractMetrics;
  for (const [name, value] of Object.entries(metrics) as [keyof ContractMetrics, ContractMetrics[keyof ContractMetrics]][]) {
    const decl = skill.metrics?.find((m) => m.name === name);
    const readAt = [decl?.phase ?? value.phase, decl?.baselinePhase].filter((p): p is string => typeof p === 'string');
    if (readAt.some((p) => missing.has(p))) continue;
    kept[name] = value;
  }
  return kept;
}
