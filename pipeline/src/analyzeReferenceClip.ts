import type { FrameLandmarks, ContractMetrics, Side, Phases, FrameFeatures } from './types';
import { deriveRenderableClip } from './renderable';
import { computePhaseMetrics } from './metrics';
import type { LateralityConfig, LateralityMargin } from './laterality';
import type { SkillDefinition } from './skill';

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
  skill?: Pick<SkillDefinition, 'frameSignals' | 'phases' | 'metrics'>,
): ReferenceClipAnalysis {
  const { side, fps, phases, features, canonicalYawDegrees, lateralityConfident, lateralityMargin } = deriveRenderableClip(
    frames,
    lateralityConfig,
    skill,
  );
  const metrics = computePhaseMetrics(features, phases, fps, skill);
  return { side, fps, phases, features, metrics, canonicalYawDegrees, lateralityConfident, lateralityMargin };
}
