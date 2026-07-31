import type { FrameLandmarks, ContractMetrics, Side, Phases, FrameFeatures } from './types';
import { deriveRenderableClip } from './renderable';
import { computePhaseMetrics } from './metrics';
import type { LateralityConfig } from './laterality';

/**
 * Everything derived from ONE curated reference clip. Every reference clip
 * for a skill gets analyzed this way and contributes its `metrics` to that
 * skill's single tolerance profile (see `diff.ts`'s `buildToleranceProfile`)
 * - there is no per-clip "representative" selection or per-camera-angle
 * grouping; this is the offline, no-latency-pressure counterpart to
 * `analyzeAttempt`, and deliberately returns the exact same shape (`side`,
 * `fps`, `phases`, `features`, `metrics`, `canonicalYawDegrees`) so
 * reference and attempt data are trivially comparable - see
 * docs/ARCHITECTURE.md.
 */
export interface ReferenceClipAnalysis {
  side: Side;
  fps: number;
  phases: Phases;
  features: (FrameFeatures | null)[];
  metrics: ContractMetrics;
  canonicalYawDegrees: number;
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
export function analyzeReferenceClip(frames: FrameLandmarks[], lateralityConfig: LateralityConfig): ReferenceClipAnalysis {
  const { side, fps, phases, features, canonicalYawDegrees } = deriveRenderableClip(frames, lateralityConfig);
  const metrics = computePhaseMetrics(features, phases, fps);
  return { side, fps, phases, features, metrics, canonicalYawDegrees };
}
