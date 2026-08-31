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
  describeMargin,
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
  type SkillDefinition,
  type ToleranceProfile,
  type Side,
  type Phases,
  type ContractMetrics,
  type DiffResult,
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
  /** Task 7 (#11 R6): the skill driving feature/phase/metric extraction -
   * this devtool used to call `extractFeatureSeries`/`detectPhases`/
   * `computePhaseMetrics` with no third argument at all, relying on their
   * pre-skill-parameter default. Every caller now loads the real skill
   * (`loadSkill` in server.ts) and passes it here instead. */
  // `validity` is included so the release-is-raise gate below can mirror
  // analyzeAttempt's own opt-in rule rather than re-deriving it from the
  // 'release' PhaseDecl - see that gate's comment.
  skill: Pick<SkillDefinition, 'frameSignals' | 'phases' | 'metrics' | 'validity'>;
  /** Omit for a reference clip being analyzed on its own (it IS a
   * contributor to the band, not something diffed against one). */
  referenceBand?: { metrics: ToleranceProfile } | null;
  /** Reference clips skip the two attempt-only gates (validity,
   * release-is-raise) - curated clips have no such guarantee to check,
   * matching `analyzeReferenceClip.ts`'s own lack of a validity gate. */
  isReference: boolean;
}

/**
 * The same intermediate values as `StageResult[]`'s `data` fields, but typed
 * and addressed by name instead of `unknown` behind a `stages.find(...)`
 * lookup - a caller that needs to actually USE a value (not just display it,
 * e.g. `server.ts`'s `handleLiveRun` persisting `createPoseExtraction`)
 * should read it from here, not re-derive it from `StageResult.data` via an
 * `as` cast. Every field is optional because a run can stop early (a gate
 * failure) before some or all of these are ever computed - present exactly
 * when the corresponding stage in `stages` reached 'ok'/'warn'.
 */
export interface RunStagesResult {
  stages: StageResult[];
  side?: Side;
  fps?: number;
  canonicalYawDegrees?: number;
  phases?: Phases;
  metrics?: ContractMetrics;
  diffs?: DiffResult;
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
export function runStages(frames: FrameLandmarks[], opts: RunStagesOptions, onStage?: (stage: StageResult) => void): RunStagesResult {
  const stages: StageResult[] = [];
  const result: RunStagesResult = { stages };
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
  if (frames.length === 0) return result;

  const { frames: canonicalFrames, yawDegrees } = canonicalizeFrames(frames);
  result.canonicalYawDegrees = yawDegrees;
  push({
    name: 'canonicalize',
    label: 'Canonicalization',
    status: 'ok',
    summary: `yaw ${yawDegrees.toFixed(1)}°`,
    data: { yawDegrees },
  });

  const laterality = resolveLaterality(canonicalFrames, opts.lateralityConfig);
  result.side = laterality.side;
  push({
    name: 'laterality',
    label: 'Laterality resolution',
    status: laterality.confident ? 'ok' : 'fail',
    summary: laterality.confident
      ? `${laterality.side} (${describeMargin(laterality)})`
      : `${laterality.side} - NOT CONFIDENT (${describeMargin(laterality)})`,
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
    if (!validity.valid) return result;

    const lateralityCheck = checkLateralityConfidence(laterality);
    push({
      name: 'lateralityConfidence',
      label: 'Laterality confidence gate',
      status: lateralityCheck.valid ? 'ok' : 'fail',
      summary: lateralityCheck.valid ? 'passed' : (lateralityCheck.message ?? 'ambiguous'),
      data: lateralityCheck,
    });
    if (!lateralityCheck.valid) return result;
  }

  const fps = inferFpsFromFrames(canonicalFrames);
  result.fps = fps;
  const features = extractFeatureSeries(canonicalFrames, laterality.side, opts.skill);
  const featuredCount = features.filter((f) => f !== null).length;
  push({
    name: 'features',
    label: 'Feature extraction',
    status: featuredCount === features.length ? 'ok' : featuredCount > 0 ? 'warn' : 'fail',
    summary: `${featuredCount}/${features.length} frames with features, fps=${fps.toFixed(1)}`,
    data: { fps, features },
  });

  const phases = detectPhases(features, fps, opts.skill);
  result.phases = phases;
  push({
    name: 'phases',
    label: 'Phase detection',
    status: 'ok',
    // Built from what detection resolved, not basketball's four literal
    // names - those read `undefined` for every other skill while the stage
    // still reported 'ok'. Sorted by FRAME INDEX so the summary reads in
    // motion order: `phases` key order is whatever the object was built in
    // (and, once stored, whatever Postgres hands back), not chronological.
    summary: Object.entries(phases)
      .sort(([, a], [, b]) => a - b)
      .map(([phase, frameIdx]) => `${phase}=${frameIdx}`)
      .join(' '),
    data: { phases },
  });

  if (!opts.isReference) {
    // Mirrors analyzeAttempt's gate EXACTLY (pipeline/src/analyzeAttempt.ts,
    // the `armRaiseSignal` block) - this debugger exists to re-derive what
    // the real pipeline does, so any rule of its own is a way for the two to
    // disagree. The gate is opt-in per skill: the signal name comes from
    // `validity.armRaiseSignal`, and a skill that declares no `validity`
    // block does not get the gate at all. "We didn't see your shooting arm
    // rise into a release" is basketball semantics; golf has no release
    // phase to apply it to.
    //
    // This used to read `params.signal` off the 'release' PhaseDecl instead.
    // That agreed with analyzeAttempt for basketball only by coincidence
    // (both are "wristY"), and for any skill without a 'release' phase it
    // threw outright - which is what stopped every golf attempt here dead,
    // after extraction and phase detection had already succeeded.
    const armRaiseSignal = opts.skill.validity?.armRaiseSignal;
    if (armRaiseSignal !== undefined) {
      const releaseCheck = checkReleaseIsRaise(features, phases.setup, phases.release, armRaiseSignal);
      push({
        name: 'releaseIsRaise',
        label: 'Release-is-raise check',
        status: releaseCheck.valid ? 'ok' : 'fail',
        summary: releaseCheck.valid ? 'passed' : (releaseCheck.message ?? 'failed'),
        data: releaseCheck,
      });
      if (!releaseCheck.valid) return result;
    }
  }

  const metrics = computePhaseMetrics(features, phases, fps, opts.skill);
  result.metrics = metrics;
  push({
    name: 'metrics',
    label: 'Phase metrics',
    status: 'ok',
    summary: 'computed 6 contract metrics',
    data: { metrics },
  });

  if (opts.referenceBand) {
    const diffs = alignAndDiff(metrics, opts.referenceBand.metrics);
    result.diffs = diffs;
    const values = Object.values(diffs);
    const inBand = values.filter((d) => d.inBand).length;
    push({
      name: 'diff',
      label: 'Diff vs. reference band',
      status: inBand === values.length ? 'ok' : inBand > 0 ? 'warn' : 'fail',
      summary: `${inBand}/${values.length} metrics in band`,
      data: { diffs, bands: opts.referenceBand.metrics },
    });
  }

  return result;
}
