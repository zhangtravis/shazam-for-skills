import type { ObjectTracks } from './tracks';
import type { FrameLandmarks, ContractMetrics, Side, Phases, FrameFeatures, DiffResult, ToleranceProfile } from './types';
import { dropPoseGlitches } from './poseGlitches';
import { canonicalizeFrames } from './canonicalize';
import { resolveLaterality, type LateralityConfig } from './laterality';
import { checkAttemptValidity, checkReleaseIsRaise, checkLateralityConfidence, checkPhaseOrder, checkFacingCamera, motionFrames, lateralitySegmentFor, type ValidityResult } from './validity';
import { extractFeatureSeries } from './features';
import { detectPhases } from './keyEvents';
import { computePhaseMetrics } from './metrics';
import { inferFpsFromFrames } from './renderable';
import { alignAndDiff } from './diff';
import type { SkillDefinition } from './skill';

export interface AttemptAnalysis {
  valid: true;
  side: Side;
  fps: number;
  phases: Phases;
  features: (FrameFeatures | null)[];
  metrics: ContractMetrics;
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
 * Stage order matches `docs/design/README.md`'s MoCap diagram:
 *
 * A. Canonicalize world landmarks into a single body-relative frame (see
 *    canonicalize.ts) - BEFORE laterality or any feature depends on it.
 * B. Resolve laterality (see laterality.ts) - which side is the working
 *    limb, from the skill's declared config. Run on `longestLateralitySegment`
 *    (validity.ts), not the raw frames - a hallucinated tail (camera pans
 *    away, MediaPipe keeps returning isolated plausible-looking garbage on
 *    an empty background) can otherwise inflate an excursion computation
 *    enough to flip the pick. See ondevice-parity-findings.md's "Case 1".
 *    Everything AFTER this step still uses the full `canonicalFrames` -
 *    only the side DECISION is made from the trimmed segment.
 * C. Validity gate - reject degenerate input (empty clip, no person, no
 *    shot-shaped wrist motion) BEFORE phase detection runs on it. Unlike
 *    curated reference clips, live user video has no such guarantee - see
 *    docs/PIPELINE.md §13. Runs BEFORE the laterality-confidence gate
 *    (step below) deliberately: an empty/no-person/barely-tracked clip has
 *    no real laterality signal on EITHER side either, and "that clip had no
 *    frames we could read" is a more specific, more actionable message than
 *    "couldn't tell which arm is which" for that case - the gross checks
 *    don't need a correct `side` to fire (they don't look at per-side data
 *    at all until the wrist-travel check, the last of the three).
 * C2. Gate on laterality's OWN confidence, now that gross degenerate-input
 *    cases are ruled out. A low-confidence pick makes every downstream
 *    side-specific measurement meaningless, not just `side` itself - see
 *    `laterality.ts`'s `CONFIDENCE_MARGIN_RATIO`.
 * D. Per-frame world-space features, then phase boundaries.
 * E. Confirm the detected release is really a raise above setup, not e.g.
 *    a bend-down that happened to pass the coarser wrist-travel check above.
 * F. Collapse the feature series to the six contract-level metrics.
 * G. Diff against the skill's tolerance profile (see diff.ts's
 *    `buildToleranceProfile`, aggregated across every reference clip for
 *    the skill regardless of camera angle).
 */
export function analyzeAttempt(
  frames: FrameLandmarks[],
  referenceProfile: ToleranceProfile,
  lateralityConfig: LateralityConfig,
  skill?: Pick<SkillDefinition, 'frameSignals' | 'phases' | 'metrics' | 'validity'>,
  options?: { objects?: ObjectTracks },
): AttemptAnalysis | InvalidAttempt {
  // Same glitch cleaning as deriveRenderableClip (poseGlitches.ts).
  const { frames: canonicalFrames, yawDegrees } = canonicalizeFrames(dropPoseGlitches(frames));
  const laterality = resolveLaterality(lateralitySegmentFor(canonicalFrames, lateralityConfig), lateralityConfig);
  const { side } = laterality;

  const validity = checkAttemptValidity(canonicalFrames, side);
  if (!validity.valid) return { valid: false, validity };

  const lateralityCheck = checkLateralityConfidence(laterality);
  if (!lateralityCheck.valid) return { valid: false, validity: lateralityCheck };

  const fps = inferFpsFromFrames(canonicalFrames);
  const features = extractFeatureSeries(canonicalFrames, side, skill);
  const phases = detectPhases(features, fps, skill, options);

  // Which way the player faces is judged over the motion the phases span,
  // not the whole clip - so it runs after phase detection (motionFrames).
  // Still before the phase-order gate: a clip filmed from behind should hear
  // that, not "incomplete motion", when its phases also collapse.
  if (skill?.validity?.facingCamera) {
    const facingCheck = checkFacingCamera(motionFrames(canonicalFrames, phases, skill.validity.orderedPhases));
    if (!facingCheck.valid) return { valid: false, validity: facingCheck };
  }

  // checkReleaseIsRaise's wrist-height signal name is skill-declared, not
  // hardcoded, and the gate itself is opt-in per skill via three cases:
  //   - no `skill` passed          -> 'wristYImage' (the pre-Task-5 default
  //     name), unchanged from before this file threaded a skill at all -
  //     this is what preserves byte-identical output for every existing
  //     no-skill call site and the golden oracle.
  //   - `skill.validity?.armRaiseSignal` set -> use that name. Basketball
  //     declares "wristY" (content/skills/basketball-free-throw.json) -
  //     its real frameSignals entry, not the pre-Task-5 default, so
  //     checkReleaseIsRaise reads a key that actually exists on `features`.
  //   - `skill` passed but no `armRaiseSignal` -> skip the gate entirely,
  //     treating it as valid. "We didn't see your shooting arm rise into a
  //     release" is basketball semantics; golf has no release phase to
  //     apply it to, and a skill that doesn't declare the signal must not
  //     be forced through a check it has no frame signal to satisfy.
  const orderedPhases = skill?.validity?.orderedPhases;
  if (orderedPhases !== undefined) {
    const orderCheck = checkPhaseOrder(phases, orderedPhases);
    if (!orderCheck.valid) return { valid: false, validity: orderCheck };
  }

  const armRaiseSignal = skill === undefined ? 'wristYImage' : skill.validity?.armRaiseSignal;
  if (armRaiseSignal !== undefined) {
    const releaseCheck = checkReleaseIsRaise(features, phases.setup, phases.release, armRaiseSignal);
    if (!releaseCheck.valid) return { valid: false, validity: releaseCheck };
  }

  const metrics = computePhaseMetrics(features, phases, fps, skill);

  const diffs = alignAndDiff(metrics, referenceProfile);

  return { valid: true, side, fps, phases, features, metrics, canonicalYawDegrees: yawDegrees, diffs };
}
