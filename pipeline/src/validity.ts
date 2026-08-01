import type { FrameLandmarks, FrameFeatures, Side } from './types';
import * as L from './landmarks';

export type ValidityFailure =
  | 'no_frames'
  | 'low_detection_rate'
  | 'no_person'
  | 'insufficient_wrist_travel'
  | 'no_arm_raise'
  | 'ambiguous_laterality';

export interface ValidityResult {
  valid: boolean;
  failure: ValidityFailure | null;
  /** Human-readable reason, safe to surface to the user (see docs/UI-DESIGN.md
   * copy rules: say what happened + what to do). Null when valid. */
  message: string | null;
  /** Diagnostics, useful for logging / tuning thresholds. */
  detectionRate: number;
  wristTravelBodyFractions: number;
}

// A real free-throw raises the wrist from around hip/pocket height to above
// the head - a large fraction of standing body height. These thresholds are
// deliberately loose: the goal is to reject clearly-degenerate input (a
// static pose, a non-shot video, the camera pointed at the floor), NOT to
// judge shot quality. Anything with a plausible shot-shaped wrist arc should
// pass and let the real metrics do the judging.
const MIN_DETECTION_RATE = 0.5;
const MIN_WRIST_TRAVEL_BODY_FRACTIONS = 0.25;

/**
 * Guards the pipeline against degenerate user input BEFORE phase detection /
 * metric computation run on it - unlike curated reference clips, a live
 * attempt might be someone standing still, a mis-aimed camera, a non-shot
 * video, or a clip where the shooter never really appears. Without this
 * gate, detectPhases still returns *some* frame indices and computePhaseMetrics
 * still returns *some* numbers, all meaningless - "garbage in, confident
 * garbage out." Better to fail loudly with an actionable message.
 *
 * Measures wrist vertical travel in image space as a fraction of the
 * shooter's own standing height (shoulder-to-ankle), so the threshold is
 * scale/framing-invariant - a shooter far from the camera and one close up
 * both produce comparable fractions.
 */
export function checkAttemptValidity(frames: FrameLandmarks[], side: Side): ValidityResult {
  const base = (over: Partial<ValidityResult>): ValidityResult => ({
    valid: false,
    failure: null,
    message: null,
    detectionRate: 0,
    wristTravelBodyFractions: 0,
    ...over,
  });

  if (frames.length === 0) {
    return base({ failure: 'no_frames', message: "That clip had no frames we could read. Try recording again." });
  }

  const detected = frames.filter((f) => f.detected && f.image);
  const detectionRate = detected.length / frames.length;

  if (detected.length === 0) {
    return base({ failure: 'no_person', detectionRate, message: "Couldn't spot a person in that clip. Get your full body in frame and re-record." });
  }
  if (detectionRate < MIN_DETECTION_RATE) {
    return base({
      failure: 'low_detection_rate',
      detectionRate,
      message: "We lost track of you for too much of that clip. Get your full body in frame with good lighting and re-record.",
    });
  }

  const wristIdx = side === 'right' ? L.RIGHT_WRIST : L.LEFT_WRIST;
  const shoulderIdx = side === 'right' ? L.RIGHT_SHOULDER : L.LEFT_SHOULDER;
  const ankleIdx = side === 'right' ? L.RIGHT_ANKLE : L.LEFT_ANKLE;

  const wristYs = detected.map((f) => f.image![wristIdx][1]);
  const wristTravel = Math.max(...wristYs) - Math.min(...wristYs);

  // median standing body height (shoulder->ankle) in image space, as the
  // scale reference. Median rather than mean to shrug off a few bad frames.
  const bodyHeights = detected
    .map((f) => Math.abs(f.image![ankleIdx][1] - f.image![shoulderIdx][1]))
    .sort((a, b) => a - b);
  const bodyHeight = bodyHeights[Math.floor(bodyHeights.length / 2)] || 1;
  const wristTravelBodyFractions = wristTravel / bodyHeight;

  if (wristTravelBodyFractions < MIN_WRIST_TRAVEL_BODY_FRACTIONS) {
    return base({
      failure: 'insufficient_wrist_travel',
      detectionRate,
      wristTravelBodyFractions,
      message: "We didn't see a shooting motion in that clip. Record yourself taking a full shot, from setup through follow-through.",
    });
  }

  return { valid: true, failure: null, message: null, detectionRate, wristTravelBodyFractions };
}

/**
 * Secondary check runnable AFTER phase detection: confirms the wrist is
 * actually higher (smaller image-y) at the detected release than at setup -
 * i.e. an arm-raise really happened between those phases. Catches cases
 * where wrist travel existed (passing the pre-check) but not as a
 * setup->release raise (e.g. the arc came from bending down, not shooting up).
 */
export function checkReleaseIsRaise(
  features: (FrameFeatures | null)[],
  setupFrame: number,
  releaseFrame: number,
): ValidityResult {
  const setup = features[setupFrame];
  const release = features[releaseFrame];
  const detectionRate = 1;
  if (!setup || !release) {
    return { valid: false, failure: 'no_person', message: "Couldn't read the key moments of that shot. Re-record with your full body in frame.", detectionRate, wristTravelBodyFractions: 0 };
  }
  // smaller image-y = higher up. Require release meaningfully above setup.
  if (release.wristYImage >= setup.wristYImage) {
    return {
      valid: false,
      failure: 'no_arm_raise',
      message: "We didn't see your shooting arm rise into a release. Record a full shooting motion and try again.",
      detectionRate,
      wristTravelBodyFractions: 0,
    };
  }
  return { valid: true, failure: null, message: null, detectionRate, wristTravelBodyFractions: 0 };
}

/**
 * Gate on `resolveLaterality`'s own confidence. Runs in `analyzeAttempt`
 * AFTER `checkAttemptValidity`'s gross degenerate-input checks (no_frames /
 * no_person / low_detection_rate don't need a correct `side` to fire, and
 * are more specific, more actionable failures than "ambiguous" for a clip
 * with no real signal at all) but BEFORE anything that trusts `side` for a
 * genuine per-arm measurement - a low-confidence side pick makes every
 * downstream side-specific measurement meaningless, not just `side` itself.
 * See `laterality.ts`'s `CONFIDENCE_MARGIN_RATIO` for why a margin this thin
 * isn't trusted, and docs/PIPELINE.md §4.2 for the real clip that motivated
 * it - a naive signal would have confidently picked the wrong arm there.
 */
export function checkLateralityConfidence(laterality: { confident: boolean }): ValidityResult {
  if (!laterality.confident) {
    return {
      valid: false,
      failure: 'ambiguous_laterality',
      message: "Couldn't confidently tell which arm is your shooting arm from this clip - the two sides looked too similar to call. Try filming more from the side, with the shooting arm clearly unobstructed.",
      detectionRate: 1,
      wristTravelBodyFractions: 0,
    };
  }
  return { valid: true, failure: null, message: null, detectionRate: 1, wristTravelBodyFractions: 0 };
}
