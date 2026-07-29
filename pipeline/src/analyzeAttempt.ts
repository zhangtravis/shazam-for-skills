import type { FrameLandmarks, ContractMetrics, Side, Phases, FrameFeatures, DiffResult, ToleranceProfile } from './types';
import { pickShootingSide } from './shootingSide';
import { checkAttemptValidity, checkReleaseIsRaise, type ValidityResult } from './validity';
import { extractFeatureSeries } from './features';
import { detectPhases } from './keyEvents';
import { computePhaseMetrics } from './metrics';
import { inferFpsFromFrames } from './renderable';
import { computeCameraOrientation, orientationToYawDegrees, type OrientationVector } from './cameraAngle';
import { alignAndDiff } from './diff';

export interface AttemptAnalysis {
  valid: true;
  side: Side;
  fps: number;
  phases: Phases;
  features: (FrameFeatures | null)[];
  metrics: ContractMetrics;
  cameraOrientation: OrientationVector;
  /** Descriptive metadata only (see cameraAngle.ts) - does not gate which
   * reference data `diffs` below is computed against. There is one
   * tolerance profile per skill, not one per camera angle. */
  canonicalYawDegrees: number;
  diffs: DiffResult;
}

export interface InvalidAttempt {
  valid: false;
  validity: ValidityResult;
}

/**
 * Runs a live user attempt through the full pipeline, exactly as far as
 * "diffed against the skill's reference tolerance profile" - coaching text
 * generation (the `coach` package) is a separate, later stage that consumes
 * this function's `diffs`.
 *
 * A. Shooting side - needed before the validity gate can check wrist travel
 *    on the correct arm.
 * B. Validity gate - reject degenerate input (empty clip, no person, no
 *    shot-shaped wrist motion) BEFORE phase detection runs on it. Unlike
 *    curated reference clips, live user video has no such guarantee - see
 *    docs/PIPELINE.md §13.
 * C. Per-frame world-space features, then phase boundaries.
 * D. Confirm the detected release is really a raise above setup, not e.g.
 *    a bend-down that happened to pass the coarser wrist-travel check above.
 * E. Collapse the feature series to the six contract-level metrics.
 * F. Camera orientation - descriptive metadata only (see cameraAngle.ts's
 *    doc comment - camera angle no longer selects which reference data to
 *    diff against; every skill has exactly one tolerance profile).
 * G. Diff against the skill's tolerance profile (see diff.ts's
 *    `buildToleranceProfile`, aggregated across every reference clip for
 *    the skill regardless of camera angle).
 */
export function analyzeAttempt(frames: FrameLandmarks[], referenceProfile: ToleranceProfile): AttemptAnalysis | InvalidAttempt {
  const { side } = pickShootingSide(frames);

  const validity = checkAttemptValidity(frames, side);
  if (!validity.valid) return { valid: false, validity };

  const fps = inferFpsFromFrames(frames);
  const features = extractFeatureSeries(frames, side);
  const phases = detectPhases(features, fps);

  const releaseCheck = checkReleaseIsRaise(features, phases.setup, phases.release);
  if (!releaseCheck.valid) return { valid: false, validity: releaseCheck };

  const metrics = computePhaseMetrics(features, phases, fps);

  const cameraOrientation = computeCameraOrientation(frames);
  const canonicalYawDegrees = orientationToYawDegrees(cameraOrientation);

  const diffs = alignAndDiff(metrics, referenceProfile);

  return { valid: true, side, fps, phases, features, metrics, cameraOrientation, canonicalYawDegrees, diffs };
}
