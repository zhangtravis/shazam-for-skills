import type { FrameLandmarks, ContractMetrics, Side, Phases, FrameFeatures } from './types';
import { deriveRenderableClip } from './renderable';
import { computePhaseMetrics } from './metrics';
import { computeCameraOrientation, orientationToYawDegrees, type OrientationVector } from './cameraAngle';

/**
 * Everything derived from ONE curated reference clip. Every reference clip
 * for a skill gets analyzed this way and contributes its `metrics` to that
 * skill's single tolerance profile (see `diff.ts`'s `buildToleranceProfile`)
 * - there is no per-clip "representative" selection or per-camera-angle
 * grouping; this is the offline, no-latency-pressure counterpart to
 * `analyzeAttempt`, and deliberately returns the exact same shape (`side`,
 * `fps`, `phases`, `features`, `metrics`, orientation) so reference and
 * attempt data are trivially comparable - see docs/ARCHITECTURE.md.
 */
export interface ReferenceClipAnalysis {
  side: Side;
  fps: number;
  phases: Phases;
  features: (FrameFeatures | null)[];
  metrics: ContractMetrics;
  orientation: OrientationVector;
  canonicalYawDegrees: number;
}

/**
 * Stage-by-stage analysis of a single reference clip's raw landmarks.
 *
 * A. Derive shooting side, fps, per-frame features, and phase boundaries -
 *    via `deriveRenderableClip`, the SAME reconciliation function every
 *    renderer and every write path uses (see docs/ARCHITECTURE.md
 *    "Reconciled pipeline output"). A reference clip and a user attempt can
 *    never disagree about what "side" or "phases" means for otherwise-
 *    identical landmark data, because it's the same code computing both.
 * B. Collapse the per-frame feature series to the six contract-level
 *    metrics, one value per phase.
 * C. Compute this clip's own camera orientation - descriptive metadata
 *    only (see cameraAngle.ts's doc comment), not used to select which
 *    reference data anything gets compared against.
 */
export function analyzeReferenceClip(frames: FrameLandmarks[]): ReferenceClipAnalysis {
  const { side, fps, phases, features } = deriveRenderableClip(frames);
  const metrics = computePhaseMetrics(features, phases, fps);
  const orientation = computeCameraOrientation(frames);
  const canonicalYawDegrees = orientationToYawDegrees(orientation);
  return { side, fps, phases, features, metrics, orientation, canonicalYawDegrees };
}
