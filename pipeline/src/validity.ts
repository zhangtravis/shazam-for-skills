import type { FrameLandmarks, FrameFeatures, Side } from './types';
import type { LateralityConfig } from './laterality';
import * as L from './landmarks';

export type ValidityFailure =
  | 'no_frames'
  | 'no_contiguous_segment'
  | 'no_person'
  | 'clip_appears_rotated'
  | 'clip_appears_upside_down'
  | 'insufficient_wrist_travel'
  | 'no_arm_raise'
  | 'incomplete_motion'
  | 'filmed_from_behind'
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
const MIN_TRUSTED_RUN_FRAMES = 3;

/**
 * Below this, the tracked body's own bounding box (shoulders/hips/ankles/
 * wrists) is wider than it is tall by enough to flag the clip as filmed or
 * encoded sideways, rather than trust the pose model's coordinates.
 *
 * Not a metadata check: `app/modules/pose-extractor`'s `FrameRotator`
 * already corrects a clip whose rotation is carried as display-matrix
 * metadata (see `scripts/verifyRotationHandling.ts`) before MediaPipe ever
 * sees it. This catches the OTHER case - a clip whose rotation is baked
 * into the pixels with no metadata to read at all, confirmed real on
 * `real-clip-free-throw-woman-left.json` (`pipeline/test/realClipCoverage.
 * test.ts`'s own doc comment: "ffprobe reports NO rotation side-data/tag on
 * the container - there is nothing for a rotation-metadata fix to read").
 * The app accepts a library-picked video as well as a live camera capture
 * (`app/app/index.tsx`'s `ImagePicker` usage) - a clip re-encoded or edited
 * outside the app before being picked can carry exactly this defect, so
 * this is a real path a live attempt can take, not just a curation-pipeline
 * concern.
 *
 * Threshold chosen from real data, not guessed: median body-bbox height/
 * width across every real clip's longest tracked segment -
 *
 *   confirmed rotated: real-clip-free-throw-woman-left          0.50
 *   every other real clip checked (28 total, basketball/golf/tennis,
 *   9 basketball fixtures + 12 golf harvest-inbox clips + 7 tennis
 *   reference/back-view clips):                            1.03 - 6.24
 *
 * 0.65 sits with comfortable margin on both sides of that gap (30% above
 * the one confirmed failure, 37% below the lowest legitimate clip seen) -
 * deliberately not tight against either, matching this file's other
 * thresholds' philosophy: reject the clear failure, don't risk the
 * legitimate case on a single confirmed example.
 */
const MIN_BODY_ASPECT_RATIO = 0.65;

/** Generic on purpose - shoulders, hips, ankles and wrists exist and are
 * meaningful for every skill this pipeline has (or is likely to add), unlike
 * a skill-specific signal. A standing or crouching human's bounding box over
 * these points is taller than it is wide by a wide margin in every real
 * clip checked (see `MIN_BODY_ASPECT_RATIO`'s doc comment) - this check runs
 * BEFORE any skill-specific feature extraction, so it cannot depend on one. */
const BODY_BBOX_LANDMARKS = [
  L.LEFT_SHOULDER, L.RIGHT_SHOULDER, L.LEFT_HIP, L.RIGHT_HIP,
  L.LEFT_ANKLE, L.RIGHT_ANKLE, L.LEFT_WRIST, L.RIGHT_WRIST,
];

/** Height/width of the bounding box over `BODY_BBOX_LANDMARKS`'s confidently-
 * tracked points, or `null` when fewer than 4 of them are (too little of the
 * body visible to say anything about orientation either way - not this
 * check's job to flag, `no_person`/`no_contiguous_segment` already own
 * "not enough of the body is visible"). */
function bodyAspectRatio(frame: FrameLandmarks): number | null {
  if (!frame.detected || !frame.image) return null;
  const points = BODY_BBOX_LANDMARKS.map((i) => frame.image![i]).filter((p) => p[3] >= 0.5);
  if (points.length < 4) return null;
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  const width = Math.max(...xs) - Math.min(...xs);
  const height = Math.max(...ys) - Math.min(...ys);
  return width === 0 ? null : height / width;
}

/**
 * Whether a frame's torso is right-side up: shoulders above hips above
 * ankles, in image-y (smaller y is higher on screen). Unlike
 * `MIN_BODY_ASPECT_RATIO`, this is not an empirically-tuned threshold - it's
 * a definitional fact about a standing or crouching human that a 180-degree
 * upside-down clip (same aspect ratio as upright, so invisible to the
 * aspect-ratio check above) violates and nothing else does. Deliberately
 * excludes the nose/head: measured 1/150 frames on a real clip (IMG_9727,
 * `scripts/harvest-inbox/golf/`) momentarily violate head-above-shoulders
 * during a real swing (the head tilts and dips - genuine motion, not
 * upside-down footage), while shoulder/hip/ankle ordering held on every
 * frame of every real clip checked (12 golf clips, 7 tennis clips, ~1500
 * frames, 0 violations) - the head is the wrong joint to anchor this on. */
function isUprightFrame(frame: FrameLandmarks): boolean | null {
  if (!frame.detected || !frame.image) return null;
  const image = frame.image;
  const idxs = [L.LEFT_SHOULDER, L.RIGHT_SHOULDER, L.LEFT_HIP, L.RIGHT_HIP, L.LEFT_ANKLE, L.RIGHT_ANKLE];
  if (idxs.some((i) => image[i][3] < 0.5)) return null;
  const shoulderY = (image[L.LEFT_SHOULDER][1] + image[L.RIGHT_SHOULDER][1]) / 2;
  const hipY = (image[L.LEFT_HIP][1] + image[L.RIGHT_HIP][1]) / 2;
  const ankleY = (image[L.LEFT_ANKLE][1] + image[L.RIGHT_ANKLE][1]) / 2;
  return shoulderY < hipY && hipY < ankleY;
}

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
  // Bridge real, scattered dropouts (occlusion, motion blur), then trim
  // detection blips hanging off either end of the run. A hallucinated tail
  // is detections of a few frames at a time after a gap; interior short runs
  // between dropouts are real motion. Measured 2026-09-15 by knocking bursts
  // of 1-4 frames out of real tennis and golf clips: the zero-gap run this
  // replaced then covered a fraction of the stroke and picked the wrong arm
  // (stEhSvoou4g, IMG_9726).
  const segment = trimEndBlips(longestDetectedSegment(frames), MIN_TRUSTED_RUN_FRAMES);
  return segment.length >= MIN_SEGMENT_DETECTED_FRAMES ? segment : longestDetectedSegment(frames);
}

/** The frames `resolveLaterality` should read for a given declaration.
 * `stance_handedness` reads the whole clip: it finds the swing itself
 * (swing.ts, with its own edit detection) and only measures from the top of
 * the backswing to the follow-through, so a tracking tail cannot inflate it
 * the way it inflates an excursion - while trimming to one detected run cut
 * real golf swings in half when motion blur dropped a few frames of the
 * downswing (IMG_9727, IMG_9735 with 1-4 frame dropouts knocked out). */
export function lateralitySegmentFor(frames: FrameLandmarks[], config: Pick<LateralityConfig, 'model'>): FrameLandmarks[] {
  return config.model === 'stance_handedness' ? frames : longestLateralitySegment(frames);
}

/** Drops runs of consecutive frame indices shorter than `minRun` from the
 * start and end of a segment (gap frames are already excluded from it). */
function trimEndBlips(segment: FrameLandmarks[], minRun: number): FrameLandmarks[] {
  const runs: FrameLandmarks[][] = [];
  for (const f of segment) {
    const last = runs[runs.length - 1];
    if (last && f.frameIdx === last[last.length - 1]!.frameIdx + 1) last.push(f);
    else runs.push([f]);
  }
  while (runs.length > 1 && runs[runs.length - 1]!.length < minRun) runs.pop();
  while (runs.length > 1 && runs[0]!.length < minRun) runs.shift();
  return runs.flat();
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

  // Independent of `side` and runs before any side-specific check: an
  // orientation problem affects the whole clip, not one arm, and a clearer,
  // more specific message here beats a confusing "no shooting motion"
  // failure from the wrist-travel check below, which a sideways clip would
  // also likely fail (a lying-down body's wrist barely moves in image-y).
  const aspectRatios = segment.map(bodyAspectRatio).filter((r): r is number => r !== null);
  if (aspectRatios.length > 0) {
    aspectRatios.sort((a, b) => a - b);
    const medianAspectRatio = aspectRatios[Math.floor(aspectRatios.length / 2)]!;
    if (medianAspectRatio < MIN_BODY_ASPECT_RATIO) {
      return base({
        failure: 'clip_appears_rotated',
        detectionRate,
        message: "This clip looks like it might be sideways. Hold your phone upright (portrait) and make sure the video plays right-side up before you upload it, then try again.",
      });
    }
  }

  // Catches the case the aspect-ratio check above structurally cannot: a
  // 180-degree upside-down clip has the SAME bounding-box aspect ratio as an
  // upright one (rotating 180 degrees doesn't change width vs height), so it
  // sails through that check. Majority vote across the segment, not "any
  // frame violates" - a single frame's head-down bend or a brief tracking
  // glitch must not trip this (see `isUprightFrame`'s doc comment for the
  // real measurement backing that choice); only a clip that is upside down
  // for most of its length should.
  const uprightVotes = segment.map(isUprightFrame).filter((v): v is boolean => v !== null);
  if (uprightVotes.length > 0) {
    const uprightCount = uprightVotes.filter(Boolean).length;
    if (uprightCount / uprightVotes.length < 0.5) {
      return base({
        failure: 'clip_appears_upside_down',
        detectionRate,
        message: "This clip looks like it might be upside down. Hold your phone right-side up and make sure the video plays the right way before you upload it, then try again.",
      });
    }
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
 * Every phase the skill lists in `validity.orderedPhases` must land on a
 * strictly later frame than the one before it. A collapse - two phases on
 * one frame, or out of order - means the clip does not contain the whole
 * motion, and the stills and metrics built on those frames would be
 * fabricated. Measured on real phone recordings: two of twelve organic golf
 * clips (IMG_9724, IMG_9731) begin with the club already at the top of the
 * backswing, and detection honestly finds no address before it, putting
 * `address` and `top` on the same first frame.
 *
 * Opt-in per skill rather than applied to every phase list, because some
 * skills legitimately let two phases coincide - basketball's `setup` and
 * `dip` do on shooters with no distinct dip (docs/PIPELINE.md §6.4).
 */
export function checkPhaseOrder(phases: Record<string, number>, orderedPhases: string[]): ValidityResult {
  for (let k = 1; k < orderedPhases.length; k++) {
    const earlier = phases[orderedPhases[k - 1]!];
    const later = phases[orderedPhases[k]!];
    if (earlier === undefined || later === undefined) {
      throw new Error(
        `checkPhaseOrder: validity.orderedPhases names "${earlier === undefined ? orderedPhases[k - 1] : orderedPhases[k]}", ` +
          'which phase detection did not produce - check the skill declaration.',
      );
    }
    if (later <= earlier) {
      return {
        valid: false,
        failure: 'incomplete_motion',
        message: "We couldn't find the whole motion in that clip. Start recording while you're set up and still, before you begin, and keep recording until you've finished.",
        detectionRate: 1,
        wristTravelBodyFractions: 0,
      };
    }
  }
  return { valid: true, failure: null, message: null, detectionRate: 1, wristTravelBodyFractions: 0 };
}

/** Median, over detected frames, of the right shoulder's image x minus the
 * left's, in torso lengths. The pose model labels a player seen from behind
 * correctly - the right shoulder on the right of the image - so this is
 * negative facing the camera and positive from behind. Clip medians on the
 * 31 tennis clips (2026-09-14): -0.10..-0.003 for the 23 facing the camera,
 * +0.05..+0.13 for the 8 filmed from behind. A mirrored (selfie-camera)
 * recording of a player facing the camera reads as from behind too. */
export function shoulderOrderImage(frames: FrameLandmarks[]): number {
  const values: number[] = [];
  for (const f of frames) {
    if (!f.detected || !f.image) continue;
    const im = f.image;
    const torso = Math.hypot(
      (im[L.LEFT_SHOULDER][0] + im[L.RIGHT_SHOULDER][0]) / 2 - (im[L.LEFT_HIP][0] + im[L.RIGHT_HIP][0]) / 2,
      (im[L.LEFT_SHOULDER][1] + im[L.RIGHT_SHOULDER][1]) / 2 - (im[L.LEFT_HIP][1] + im[L.RIGHT_HIP][1]) / 2,
    );
    values.push((im[L.RIGHT_SHOULDER][0] - im[L.LEFT_SHOULDER][0]) / (torso || 1e-6));
  }
  values.sort((a, b) => a - b);
  return values[Math.floor(values.length / 2)] ?? 0;
}

/**
 * The frames that decide which way the player faces: the motion itself, from
 * the first to the last of `orderedPhases` (positions into `frames`), when
 * detection found them in order. Otherwise the whole clip, because there is
 * no motion to narrow to.
 *
 * Measured on a phone forehand (IMG_1039, 2026-09-18): a front-view stroke in
 * the first ~30 frames, then the player turns and walks away from the camera
 * for the remaining two thirds. The whole-clip median read "from behind" and
 * refused a stroke that was filmed exactly as the app asks.
 */
export function motionFrames(
  frames: FrameLandmarks[],
  phases: Record<string, number> | undefined,
  orderedPhases: string[] | undefined,
): FrameLandmarks[] {
  if (!phases || !orderedPhases?.length) return frames;
  const first = phases[orderedPhases[0]!];
  const last = phases[orderedPhases[orderedPhases.length - 1]!];
  if (first === undefined || last === undefined || last <= first) return frames;
  return frames.slice(first, last + 1);
}

/**
 * Rejects a clip filmed from behind the player, for skills that declare
 * `validity.facingCamera`. Tennis does: from behind, the racket arm is hidden
 * by the body through contact, and on the clips available the stroke's key
 * moments came out as much as 37 frames wrong (backview-a's contact) - a
 * wrong answer presented confidently, which is worse than asking for a
 * re-record.
 */
export function checkFacingCamera(frames: FrameLandmarks[]): ValidityResult {
  if (shoulderOrderImage(frames) <= 0) {
    return { valid: true, failure: null, message: null, detectionRate: 1, wristTravelBodyFractions: 0 };
  }
  return {
    valid: false,
    failure: 'filmed_from_behind',
    message: "It looks like this was filmed from behind the player (or with a mirrored front camera). Film from in front of the player with your phone's rear camera, so the racket arm stays in view through contact.",
    detectionRate: 1,
    wristTravelBodyFractions: 0,
  };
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
export function checkLateralityConfidence(laterality: { confident: boolean; basis?: string }): ValidityResult {
  if (!laterality.confident) {
    return {
      valid: false,
      failure: 'ambiguous_laterality',
      // stance_handedness is only unconfident when the swing barely turned -
      // "which arm is your shooting arm" is basketball's question, not golf's.
      message: laterality.basis === 'swing_rotation'
        ? "We couldn't see a full swing in that clip. Record one complete swing, from a still setup through your finish."
        // Skill-neutral on purpose: basketball films from the side and tennis
        // from in front, so naming a camera position here contradicts one of
        // them (it used to tell tennis players to film side-on).
        : "Couldn't tell which arm did the work in this clip - both arms moved too similarly. Record one full repetition with your working arm clearly in view the whole time.",
      detectionRate: 1,
      wristTravelBodyFractions: 0,
    };
  }
  return { valid: true, failure: null, message: null, detectionRate: 1, wristTravelBodyFractions: 0 };
}
