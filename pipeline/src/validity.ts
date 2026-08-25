import type { FrameLandmarks, FrameFeatures, Side } from './types';
import * as L from './landmarks';

export type ValidityFailure =
  | 'no_frames'
  | 'no_contiguous_segment'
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
const MIN_WRIST_TRAVEL_BODY_FRACTIONS = 0.25;

// Confirmed live: a real ~30s attempt with solid dead time before/after the
// actual shot (walking into position, camera briefly on empty background)
// used to get rejected outright by a whole-clip detection-rate threshold,
// even though a complete shot genuinely was in there. A human watching the
// footage would judge the SHOT, not the dead time around it - these two
// constants find the longest contiguous stretch of real detection and
// scope every check below to that stretch instead of the whole clip.
//
// MAX_GAP_FRAMES bridges brief dropouts (motion blur, a half-second
// occlusion) so one real continuous shot doesn't get split into two
// shorter segments by a couple of missed frames in the middle of it.
// MIN_SEGMENT_DETECTED_FRAMES is a noise floor - without it, a segment
// that's mostly gap with a couple of stray detected frames could pass
// on wrist-travel alone if those two frames happen to be noisy. Both
// loose on purpose, same philosophy as the thresholds above.
const MAX_GAP_FRAMES = 5;
const MIN_SEGMENT_DETECTED_FRAMES = 8;

/** The longest run of `detected` frames, tolerating gaps of up to
 * `maxGapFrames` (default `MAX_GAP_FRAMES`) between real detections. Returns
 * the frames belonging to that run (gap frames excluded - they contribute no
 * real signal to wrist travel or anything else, they just don't END the
 * run). */
export function longestDetectedSegment(frames: FrameLandmarks[], maxGapFrames = MAX_GAP_FRAMES): FrameLandmarks[] {
  let best: FrameLandmarks[] = [];
  let current: FrameLandmarks[] = [];
  let gapRun = 0;

  for (const frame of frames) {
    const detected = frame.detected && frame.image;
    if (detected) {
      current.push(frame);
      gapRun = 0;
    } else if (current.length > 0 && gapRun < maxGapFrames) {
      gapRun += 1;
    } else {
      if (current.length > best.length) best = current;
      current = [];
      gapRun = 0;
    }
  }
  if (current.length > best.length) best = current;
  return best;
}

/**
 * Trims a clip to the frames laterality resolution should trust - ZERO gap
 * tolerance, unlike `longestDetectedSegment` above. On `free-throw-woman-
 * right`, the camera pans away after release and MediaPipe keeps returning
 * isolated `detected: true` frames on an empty background; that gap
 * tolerance is designed to reach past a real dropout and re-admit exactly
 * this kind of post-dropout blip, which is right for "does a shot exist
 * here" but wrong for an excursion computation. A zero-tolerance run ends
 * at the first true dropout instead. Removing that noise doesn't make
 * every clip's remaining signal decisive - see CONFIDENCE_MARGIN_RATIO and
 * ondevice-parity-findings.md for clips where it correctly doesn't. Falls
 * back to the lenient segment when the strict run is too short
 * (`MIN_SEGMENT_DETECTED_FRAMES`) to punish a few motion-blur dropouts as
 * harshly as a real hallucinated tail.
 */
export function longestLateralitySegment(frames: FrameLandmarks[]): FrameLandmarks[] {
  const strict = longestDetectedSegment(frames, 0);
  return strict.length >= MIN_SEGMENT_DETECTED_FRAMES ? strict : longestDetectedSegment(frames);
}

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
  // Whole-clip fraction - diagnostics only (see ValidityResult's own doc
  // comment), NOT a gate: it's exactly the number that used to reject a
  // real attempt for having dead time around the shot rather than during
  // it. The segment below is what actually gates.
  const detectionRate = detected.length / frames.length;

  if (detected.length === 0) {
    return base({ failure: 'no_person', detectionRate, message: "Couldn't spot a person in that clip. Get your full body in frame and re-record." });
  }

  const segment = longestDetectedSegment(frames);
  if (segment.length < MIN_SEGMENT_DETECTED_FRAMES) {
    return base({
      failure: 'no_contiguous_segment',
      detectionRate,
      message: "We could only see you for a moment at a time in that clip. Make sure your whole shot - from setup through follow-through - happens while you're clearly in frame, then re-record.",
    });
  }

  const wristIdx = side === 'right' ? L.RIGHT_WRIST : L.LEFT_WRIST;
  const shoulderIdx = side === 'right' ? L.RIGHT_SHOULDER : L.LEFT_SHOULDER;
  const ankleIdx = side === 'right' ? L.RIGHT_ANKLE : L.LEFT_ANKLE;

  const wristYs = segment.map((f) => f.image![wristIdx][1]);
  const wristTravel = Math.max(...wristYs) - Math.min(...wristYs);

  // median standing body height (shoulder->ankle) in image space, as the
  // scale reference. Median rather than mean to shrug off a few bad frames.
  // From the same segment as wrist travel, not every detected frame in the
  // clip - a stray detected frame elsewhere (different distance from
  // camera) would give the wrong scale for THIS shot.
  const bodyHeights = segment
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
 *
 * `wristSignal` names the declared frame signal that carries wrist height -
 * the same pattern `followThroughHoldSeconds` (metrics.ts) already uses
 * correctly for the same reason: which name is correct depends on which
 * skill produced `features`. A real skill file names it "wristY"
 * (content/skills/basketball-free-throw.json); the pre-Task-5 default
 * (features.ts's PROTECTED_TEST_DEFAULT_FRAME_SIGNALS) names it
 * "wristYImage". `devtools/review/stages.ts` is a real caller on the
 * skill-driven path - passing the wrong constant here used to silently
 * compare `undefined >= undefined` (false), letting every attempt through
 * this gate regardless of whether an arm-raise actually happened.
 */
export function checkReleaseIsRaise(
  features: (FrameFeatures | null)[],
  setupFrame: number,
  releaseFrame: number,
  wristSignal: string,
): ValidityResult {
  const setup = features[setupFrame];
  const release = features[releaseFrame];
  const detectionRate = 1;
  if (!setup || !release) {
    return { valid: false, failure: 'no_person', message: "Couldn't read the key moments of that shot. Re-record with your full body in frame.", detectionRate, wristTravelBodyFractions: 0 };
  }
  const setupWristY = setup.values[wristSignal];
  const releaseWristY = release.values[wristSignal];
  if (setupWristY === undefined || releaseWristY === undefined) {
    throw new Error(
      `checkReleaseIsRaise: frame signal "${wristSignal}" was not found on the setup/release features - ` +
        'declared in the skill\'s frameSignals[]? extractFeatureSeries was called with a different skill ' +
        'than this wristSignal was named for.',
    );
  }
  // smaller image-y = higher up. Require release meaningfully above setup.
  if (releaseWristY >= setupWristY) {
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
 * no_person / no_contiguous_segment don't need a correct `side` to fire, and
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
