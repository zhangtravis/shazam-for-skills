// Shared stage-by-stage pipeline runner for the review devtool. Re-derives
// every intermediate pipeline value from ONLY a raw `FrameLandmarks[]` (what
// `pose_extractions.landmarks` always stores, and what a fresh browser
// extraction produces) by calling the exact same functions
// `analyzeAttempt.ts`/`analyzeReferenceClip.ts` already call, in the same
// order (see that file's own stage-labeled doc comment - this mirrors it).
// One function serves two callers: `server.ts`'s synchronous "re-derive from
// stored landmarks" routes (historical reference clips/attempts) and the
// SSE-streamed live-upload route (`onStage` fires as each stage completes) -
// zero duplicated pipeline logic between them, only a different driver.
//
// This intentionally stops at "diff vs. reference band" - feedback
// generation (a real Claude call) and rendering (stills) are NOT re-run here
// even for a historical item, since that would mean silently re-spending an
// API call / re-rendering images just to display a page. server.ts appends
// those two as separate stage objects built from already-stored data
// (`attempt_evaluations.coach_output`, existing rendered stillUrls) instead.
import {
  canonicalizeFrames,
  resolveLaterality,
  checkAttemptValidity,
  checkLateralityConfidence,
  checkReleaseIsRaise,
  extractFeatureSeries,
  detectPhases,
  computePhaseMetrics,
  alignAndDiff,
  inferFpsFromFrames,
  type FrameLandmarks,
  type LateralityConfig,
  type ToleranceProfile,
} from 'pipeline';

// 'running' is a live-only pseudo-status (server.ts's SSE route emits it
// before a long-running stage like extraction has actually finished, so the
// UI can show a spinner) - `runStages` itself never produces it, only
// 'ok'/'warn'/'fail' for a stage that has actually completed.
export type StageStatus = 'ok' | 'warn' | 'fail' | 'running';

export interface StageResult {
  name: string;
  label: string;
  status: StageStatus;
  summary: string;
  data: unknown;
}

export interface RunStagesOptions {
  lateralityConfig: LateralityConfig;
  /** Omit for a reference clip being analyzed on its own (it IS a
   * contributor to the band, not something diffed against one). */
  referenceBand?: { metrics: ToleranceProfile } | null;
  /** Reference clips skip the two attempt-only gates (validity,
   * release-is-raise) - curated clips have no such guarantee to check,
   * matching `analyzeReferenceClip.ts`'s own lack of a validity gate. */
  isReference: boolean;
}

/**
 * Runs every pipeline stage in order, pushing a `StageResult` after each one
 * both into the returned array and (if given) into `onStage` - the latter is
 * what lets a caller stream progress live. Stops early (returning whatever
 * stages ran so far) on a hard gate failure, exactly like `analyzeAttempt`
 * itself fails fast - a devtool showing "here's exactly how far it got, and
 * why it stopped" is more useful than forcing every later stage to run on
 * data that's already known-invalid.
 */
export function runStages(frames: FrameLandmarks[], opts: RunStagesOptions, onStage?: (stage: StageResult) => void): StageResult[] {
  const stages: StageResult[] = [];
  const push = (stage: StageResult): StageResult => {
    stages.push(stage);
    onStage?.(stage);
    return stage;
  };

  const detectedCount = frames.filter((f) => f.detected).length;
  const detectionRate = frames.length ? detectedCount / frames.length : 0;
  push({
    name: 'extraction',
    label: 'Pose extraction',
    status: frames.length === 0 ? 'fail' : detectionRate === 1 ? 'ok' : detectionRate >= 0.5 ? 'warn' : 'fail',
    summary: `${detectedCount}/${frames.length} frames detected`,
    // Full raw landmarks travel with this stage (not just a summary) so the
    // frontend's frame-by-frame scrub player has everything it needs from
    // one fetch - this is a local devtool, not the production list
    // endpoint's payload-size-conscious contract.
    data: { frameCount: frames.length, detectedCount, detectionRate, landmarks: frames },
  });
  if (frames.length === 0) return stages;

  const { frames: canonicalFrames, yawDegrees } = canonicalizeFrames(frames);
  push({
    name: 'canonicalize',
    label: 'Canonicalization',
    status: 'ok',
    summary: `yaw ${yawDegrees.toFixed(1)}°`,
    data: { yawDegrees },
  });

  const laterality = resolveLaterality(canonicalFrames, opts.lateralityConfig);
  push({
    name: 'laterality',
    label: 'Laterality resolution',
    status: laterality.confident ? 'ok' : 'fail',
    summary: laterality.confident
      ? `${laterality.side} (margin ${(laterality.marginRatio * 100).toFixed(2)}%)`
      : `${laterality.side} - NOT CONFIDENT (margin ${(laterality.marginRatio * 100).toFixed(2)}%)`,
    data: laterality,
  });

  if (!opts.isReference) {
    const validity = checkAttemptValidity(canonicalFrames, laterality.side);
    push({
      name: 'validity',
      label: 'Validity gate',
      status: validity.valid ? 'ok' : 'fail',
      summary: validity.valid ? 'passed' : (validity.message ?? validity.failure ?? 'invalid'),
      data: validity,
    });
    if (!validity.valid) return stages;

    const lateralityCheck = checkLateralityConfidence(laterality);
    push({
      name: 'lateralityConfidence',
      label: 'Laterality confidence gate',
      status: lateralityCheck.valid ? 'ok' : 'fail',
      summary: lateralityCheck.valid ? 'passed' : (lateralityCheck.message ?? 'ambiguous'),
      data: lateralityCheck,
    });
    if (!lateralityCheck.valid) return stages;
  }

  const fps = inferFpsFromFrames(canonicalFrames);
  const features = extractFeatureSeries(canonicalFrames, laterality.side);
  const featuredCount = features.filter((f) => f !== null).length;
  push({
    name: 'features',
    label: 'Feature extraction',
    status: featuredCount === features.length ? 'ok' : featuredCount > 0 ? 'warn' : 'fail',
    summary: `${featuredCount}/${features.length} frames with features, fps=${fps.toFixed(1)}`,
    data: { fps, features },
  });

  const phases = detectPhases(features, fps);
  push({
    name: 'phases',
    label: 'Phase detection',
    status: 'ok',
    summary: `setup=${phases.setup} dip=${phases.dip} release=${phases.release} followThrough=${phases.followThrough}`,
    data: { phases },
  });

  if (!opts.isReference) {
    const releaseCheck = checkReleaseIsRaise(features, phases.setup, phases.release);
    push({
      name: 'releaseIsRaise',
      label: 'Release-is-raise check',
      status: releaseCheck.valid ? 'ok' : 'fail',
      summary: releaseCheck.valid ? 'passed' : (releaseCheck.message ?? 'failed'),
      data: releaseCheck,
    });
    if (!releaseCheck.valid) return stages;
  }

  const metrics = computePhaseMetrics(features, phases, fps);
  push({
    name: 'metrics',
    label: 'Phase metrics',
    status: 'ok',
    summary: 'computed 6 contract metrics',
    data: { metrics },
  });

  if (opts.referenceBand) {
    const diffs = alignAndDiff(metrics, opts.referenceBand.metrics);
    const values = Object.values(diffs);
    const inBand = values.filter((d) => d.inBand).length;
    push({
      name: 'diff',
      label: 'Diff vs. reference band',
      status: inBand === values.length ? 'ok' : inBand > 0 ? 'warn' : 'fail',
      summary: `${inBand}/${values.length} metrics in band`,
      data: { diffs },
    });
  }

  return stages;
}
