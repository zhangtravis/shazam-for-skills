import type { FrameLandmarks, Side, WorldLandmark } from './types';
import { elbowAngle, kneeAngle } from './angles';
import * as L from './landmarks';
import { detectSwing, swingRotation, swingSamplesFromFrames } from './swing';

/** See docs/decisions/0003-laterality-model.md. `dominant_limb` serves the
 * one-arm skills (basketball, tennis); `stance_handedness` serves golf, where
 * both arms work together and the real question is which way the golfer
 * stands; `bilateral_symmetric` is for a skill with no side at all. */
export type LateralityModel = 'dominant_limb' | 'bilateral_symmetric' | 'stance_handedness';
export type LimbSet = 'arms' | 'legs';
export type LateralitySignal = 'peak_height' | 'excursion' | 'angular_velocity' | 'wrist_bend';
export type PositionLandmark = 'wrist' | 'ankle';

export interface LateralityConfig {
  model: LateralityModel;
  /** Which joint-angle function backs the `angular_velocity` signal -
   * elbowAngle for arms, kneeAngle for legs - and which landmark group
   * gates confidence (see `CONFIDENCE_LANDMARKS`). Independent of
   * `landmark`, which is a position (not angle) landmark. */
  limbSet: LimbSet;
  signal: LateralitySignal;
  /** Which position landmark the `peak_height`/`excursion` signals track. */
  landmark: PositionLandmark;
  /** `dominant_limb` only. When set, the side is decided by SUMMING each
   * listed signal's signed margin ((right - left) / max) instead of reading
   * `signal` alone, and the result is confident only when the summed margin
   * reaches `minMarginRatio`. For skills where no single signal is reliable
   * across camera angles - see `wrist_bend`'s doc comment for tennis. */
  signals?: LateralitySignal[];
  minMarginRatio?: number;
}

/**
 * How the side was decided, and the margin - but ONLY in the one case where a
 * margin is a meaningful quantity.
 *
 * A discriminated union rather than a number with sentinel values, because
 * the sentinels this replaced could not survive JSON. `marginRatio` used to be
 * `Infinity` for the single-limb case ("maximally confident") and `0` for the
 * no-evidence case. `JSON.stringify(Infinity)` is `null`, silently - so the
 * value the pipeline computed and the value any API/SSE consumer read back
 * were different, and `null > CONFIDENCE_MARGIN_RATIO` is `false`, inverting
 * "maximally confident" into "not confident at all". See issue #42.
 *
 * Encoding the not-applicable cases as the ABSENCE of the field rather than as
 * a magic value means there is nothing to misread: reaching for `marginRatio`
 * without first narrowing on `basis` is a compile error, not a runtime
 * surprise. Every field here round-trips through JSON unchanged.
 */
export type LateralityMargin =
  /** Both limbs were confidently tracked, so the two signals are genuinely
   * comparable: `|leftSignal - rightSignal| / max(|leftSignal|, |rightSignal|)`. */
  | { basis: 'both_limbs'; marginRatio: number }
  /** Exactly one limb was ever confidently tracked - the ordinary
   * occluded-limb case (e.g. a side-view free throw where the far arm is never
   * visible). There is no competing candidate to be unsure against, so the
   * pick is maximally confident and no ratio exists to report. */
  | { basis: 'single_limb' }
  /** Neither limb was ever confidently tracked. A genuine absence of evidence,
   * not a thin margin - and not something to trust. */
  | { basis: 'no_evidence' }
  /** The skill declares `bilateral_symmetric`: it measures no limb-specific
   * landmark, so there is no dominant limb to resolve and no margin to
   * report. Distinct from `no_evidence`, which means the question was asked
   * and the frames could not answer it. */
  | { basis: 'not_applicable' }
  /** `stance_handedness`: the swing's own rotation from the top of the
   * backswing to the follow-through, in radians - positive right-handed,
   * negative left-handed. Its magnitude is the confidence. */
  | { basis: 'swing_rotation'; rotationRadians: number };

interface LateralityResultBase {
  side: Side;
  /** `null` when that side was never confidently tracked in any frame. Was
   * `-Infinity`, which JSON also turns into `null` - now the absence is
   * explicit rather than an artifact of serialization. */
  leftSignal: number | null;
  rightSignal: number | null;
  /** False when the two candidate signals are too close to trust the pick -
   * see `CONFIDENCE_MARGIN_RATIO`'s doc comment. Every arm-specific metric
   * downstream depends on having picked the correct side, so an
   * unconfident result contaminates everything after it, not just `side`
   * itself - callers MUST treat `confident: false` as a hard failure
   * (analyzeAttempt does; a reference clip must be excluded from
   * `buildToleranceProfile` rather than silently pooled in - see
   * docs/PIPELINE.md §4.2's "honest caveat"). */
  confident: boolean;
}

export type LateralityResult = LateralityResultBase & LateralityMargin;

/** Human-readable margin for logs and the devtool. Returns a self-contained
 * phrase (including the word "margin" where one exists) rather than a bare
 * number, so a caller cannot produce "margin only one limb tracked" by
 * prefixing it. Exists so the display call-sites don't each re-derive what an
 * absent `marginRatio` means. */
export function describeMargin(margin: LateralityMargin): string {
  switch (margin.basis) {
    case 'both_limbs': return `margin ${(margin.marginRatio * 100).toFixed(2)}%`;
    case 'single_limb': return 'only one limb tracked, no margin to compare';
    case 'no_evidence': return 'neither limb tracked';
    case 'not_applicable': return 'not applicable - skill declares no dominant limb';
    case 'swing_rotation': return `swing rotated ${margin.rotationRadians.toFixed(2)} rad top-to-follow-through`;
  }
}

const POSITION_LANDMARK_INDEX: Record<PositionLandmark, Record<Side, number>> = {
  wrist: { left: L.LEFT_WRIST, right: L.RIGHT_WRIST },
  ankle: { left: L.LEFT_ANKLE, right: L.RIGHT_ANKLE },
};

const JOINT_ANGLE_FN: Record<LimbSet, (world: WorldLandmark[], side: Side) => number> = {
  arms: elbowAngle,
  legs: kneeAngle,
};

/**
 * A limb is occluded from most camera angles for most of a clip - the
 * shooting arm in a side-view free throw is the near, clearly-tracked one;
 * the far arm is frequently hidden behind the torso. MediaPipe still
 * returns SOME world-space estimate for an occluded landmark, but it is
 * frequently a poorly-constrained guess, not a measurement - confirmed
 * empirically on `real-clip-free-throw-right`: the far wrist's world-y hits
 * an even MORE extreme "peak" than the near, correctly-tracked wrist's real
 * release, at a frame where its own image-space visibility is 0.23 (vs 0.92
 * for the near wrist same frame, 0.96 average across the whole clip). An
 * occluded landmark's noise can be MORE extreme than the true signal, not
 * just flatter - a naive peak/excursion/angular-velocity computation has no
 * defense against this and can confidently pick the wrong limb. Every
 * signal below is gated on this per frame, per side, before computing
 * anything from it.
 */
const CONFIDENCE_LANDMARKS: Record<LimbSet, Record<Side, number[]>> = {
  arms: { left: [L.LEFT_SHOULDER, L.LEFT_ELBOW, L.LEFT_WRIST], right: [L.RIGHT_SHOULDER, L.RIGHT_ELBOW, L.RIGHT_WRIST] },
  legs: { left: [L.LEFT_HIP, L.LEFT_KNEE, L.LEFT_ANKLE], right: [L.RIGHT_HIP, L.RIGHT_KNEE, L.RIGHT_ANKLE] },
};

/** Matches metrics.ts's own MIN_VISIBILITY - the same bar the rest of the
 * pipeline already uses to decide a joint is confidently tracked. */
const MIN_VISIBILITY = 0.5;

function isConfidentlyTracked(frame: FrameLandmarks, limbSet: LimbSet, side: Side): boolean {
  if (!frame.detected || !frame.world || !frame.image) return false;
  const image = frame.image;
  return CONFIDENCE_LANDMARKS[limbSet][side].every((idx) => image[idx][3] >= MIN_VISIBILITY);
}

function confidentWorldPoints(frames: FrameLandmarks[], limbSet: LimbSet, side: Side, landmarkIdx: number): WorldLandmark[] {
  return frames.filter((f) => isConfidentlyTracked(f, limbSet, side)).map((f) => f.world![landmarkIdx]);
}

/**
 * World y is y-down (see types.ts), so physically higher is a SMALLER y -
 * negate the minimum so "larger signal = more dominant limb" holds
 * uniformly across every signal type, not just this one.
 *
 * CAUTION - conceptually unsound for a two-handed motion, not just noisy.
 * On a free throw the guide hand rides the ball up through the set and the
 * rise, releasing only near the top, so both wrists finish at nearly the
 * same height - and the guide hand can legitimately reach the HIGHER peak
 * (measured on a real back-view clip: guide-hand wrist 0.973 vs
 * shooting-hand wrist 0.941, a clean 3.2% margin the WRONG way). Height is
 * not the property that separates a working limb from a supporting one;
 * both go up. Confidence gating (see `CONFIDENCE_LANDMARKS`) hides this on
 * a side view by eliminating the occluded arm entirely, which is why this
 * signal looked fine in isolation before back-view (both-arms-visible)
 * clips existed to test it against. Prefer `excursion` - it asks what the
 * limb DID (how far it ranged through the motion), not just where it ended
 * up, and is measured correct on every real clip checked so far where this
 * is not. Kept as a declared option (a future skill's motion may
 * genuinely be about reaching a peak height, e.g. a vertical jump) but is
 * NOT the recommended default for an arms-plus-ball motion like this one -
 * see docs/PIPELINE.md §4.2 and content/skills.json.
 */
function peakHeightSignal(frames: FrameLandmarks[], limbSet: LimbSet, side: Side, landmarkIdx: number): number {
  const points = confidentWorldPoints(frames, limbSet, side, landmarkIdx);
  if (points.length === 0) return -Infinity;
  return -Math.min(...points.map((p) => p[1]));
}

/**
 * Total range of motion (the 3D diagonal of the landmark's bounding box
 * across the clip), not path length - a bounding-box range is far less
 * sensitive to jitter inflating the number than summing frame-to-frame
 * displacement would be. Measures motion rather than position: the working
 * arm travels through the whole shot (dip, rise, release, follow-through)
 * while a supporting arm drops out partway, so their ranges differ even
 * when their peak heights don't. The recommended default for basketball -
 * measured correct on every real reference clip checked (see
 * docs/PIPELINE.md §4.2), against `peak_height`'s wrong pick on a
 * both-arms-visible back view.
 *
 * Not a free lunch, and the margin is NOT always comfortable: max-min per
 * axis is still six extreme values, so this only avoids `peak_height`'s
 * occlusion-noise failure mode because it runs AFTER confidence gating
 * (see `CONFIDENCE_LANDMARKS`) - gating and excursion are a pair, neither
 * is sufficient alone. And on a real back-view clip the margin between the
 * two candidate arms came out at 0.5% - thin enough that `resolveLaterality`
 * treats it as not confident (see `CONFIDENCE_MARGIN_RATIO`) rather than
 * silently trusting a coin-flip-adjacent pick. That thinness is physical,
 * not a measurement bug: both hands travel together until release on a
 * well-formed shot, so their bounding boxes are close by construction.
 * "Excursion identifies the working limb" is measured to be true on the
 * clips checked so far, not proven true in general.
 */
function excursionSignal(frames: FrameLandmarks[], limbSet: LimbSet, side: Side, landmarkIdx: number): number {
  const points = confidentWorldPoints(frames, limbSet, side, landmarkIdx);
  if (points.length === 0) return -Infinity;
  let sumSquares = 0;
  for (let axis = 0; axis < 3; axis++) {
    const values = points.map((p) => p[axis]);
    const range = Math.max(...values) - Math.min(...values);
    sumSquares += range * range;
  }
  return Math.sqrt(sumSquares);
}

/** Peak |Δangle/Δt| of the limb set's own joint angle (elbow for arms, knee
 * for legs) across consecutive CONFIDENTLY-TRACKED frames - deliberately a
 * joint angle, not the position landmark named by `landmark`, since angular
 * velocity is a property of a joint's angle over time, not of a single
 * tracked point. Consecutive-in-the-filtered-series, not consecutive frame
 * indices - skipping an occluded frame rather than computing a velocity
 * across it avoids manufacturing a large Δangle from one confidently-tracked
 * frame to a noisy one.
 *
 * Unlike `peak_height`/`excursion`, this has not been checked against real
 * captured clips - only the two signals above were empirically compared
 * (see docs/PIPELINE.md §4.2). Treat it as plausible but unvalidated. */
function angularVelocitySignal(frames: FrameLandmarks[], limbSet: LimbSet, side: Side): number {
  const jointAngleOf = JOINT_ANGLE_FN[limbSet];
  const confident = frames.filter((f) => isConfidentlyTracked(f, limbSet, side));
  let peak = 0;
  for (let i = 1; i < confident.length; i++) {
    const dtSeconds = (confident[i].timestampMs - confident[i - 1].timestampMs) / 1000;
    if (dtSeconds <= 0) continue;
    const a0 = jointAngleOf(confident[i - 1].world!, side);
    const a1 = jointAngleOf(confident[i].world!, side);
    peak = Math.max(peak, Math.abs(a1 - a0) / dtSeconds);
  }
  return confident.length < 2 ? -Infinity : peak;
}

/** Hand landmark each arm's `wrist_bend` is measured to - MediaPipe's index
 * finger base, the most stable of its three hand points. */
const INDEX_LANDMARK: Record<Side, number> = { left: 19, right: 20 };
const ELBOW_LANDMARK: Record<Side, number> = { left: L.LEFT_ELBOW, right: L.RIGHT_ELBOW };

/** Fewer frames with both arms and both index fingers tracked than this and
 * the median bend is not used. Was 100, set when each arm was gated on its
 * own frames and a back-view clip with 41 such frames pointed at the wrong
 * arm; pairing both arms on the same frames removed that bias. Re-measured
 * 2026-09-15 on 23 tennis clips, each also at half and a third of its frame
 * rate (a 3s phone clip at 30fps, or less): 100 dropped the signal on the
 * decimated copies and left federer-b confidently wrong on excursion alone;
 * 60 still did at a third; 30 and 15 get every whole stroke right. */
const MIN_WRIST_BEND_FRAMES = 30;

/**
 * Median angle (degrees) between the forearm (elbow -> wrist) and the hand
 * (wrist -> index), in world space, over frames where BOTH arms and both
 * index fingers are confidently tracked.
 *
 * Why it exists: in tennis the racket hand grips a handle, so its wrist sits
 * laid back against the racket, while the free hand is open and straight.
 * Measured 2026-09-14 on 24 real tennis clips whose racket hand was read off
 * the video (11 forehands, 13 one-handed backhands, front, side and back
 * views): the racket hand bends more on 22/24. On its own it is not enough
 * (Wawrinka's backhand holds a straighter wrist), and neither is `excursion`
 * (20/24 - in a front-on forehand the free arm reaches wide toward the ball
 * while the racket goes back into depth, where 2D and MediaPipe's noisy z
 * both undercount it; it picked Dimitrov's free arm with 6% margin, and
 * Federer's on a backhand with 8%). Their failures are on different clips:
 * summed (`signals: ['excursion', 'wrist_bend']`), both strokes are 24/24.
 */
function wristBendSignal(frames: FrameLandmarks[], limbSet: LimbSet, side: Side): number {
  if (limbSet !== 'arms') throw new Error('laterality signal "wrist_bend" only applies to limbSet "arms"');
  const bends: number[] = [];
  for (const f of frames) {
    // BOTH arms tracked, on the same frames: gating each side on its own
    // visibility compares the two arms at different moments of the stroke,
    // and on a real back-view clip that bias alone picked the free arm.
    const other: Side = side === 'right' ? 'left' : 'right';
    if (!isConfidentlyTracked(f, limbSet, side) || !isConfidentlyTracked(f, limbSet, other)) continue;
    if (f.image![INDEX_LANDMARK.left]![3] < MIN_VISIBILITY || f.image![INDEX_LANDMARK.right]![3] < MIN_VISIBILITY) continue;
    const w = f.world!;
    const elbow = w[ELBOW_LANDMARK[side]]!, wrist = w[POSITION_LANDMARK_INDEX.wrist[side]]!, index = w[INDEX_LANDMARK[side]]!;
    const forearm = [wrist[0] - elbow[0], wrist[1] - elbow[1], wrist[2] - elbow[2]];
    const hand = [index[0] - wrist[0], index[1] - wrist[1], index[2] - wrist[2]];
    const norms = Math.hypot(forearm[0]!, forearm[1]!, forearm[2]!) * Math.hypot(hand[0]!, hand[1]!, hand[2]!);
    if (norms === 0) continue;
    const cos = (forearm[0]! * hand[0]! + forearm[1]! * hand[1]! + forearm[2]! * hand[2]!) / norms;
    bends.push((Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI);
  }
  if (bends.length < MIN_WRIST_BEND_FRAMES) return -Infinity;
  bends.sort((a, b) => a - b);
  return bends[Math.floor(bends.length / 2)]!;
}

function computeSignal(frames: FrameLandmarks[], config: LateralityConfig, side: Side): number {
  if (config.signal === 'angular_velocity') return angularVelocitySignal(frames, config.limbSet, side);
  if (config.signal === 'wrist_bend') return wristBendSignal(frames, config.limbSet, side);
  const idx = POSITION_LANDMARK_INDEX[config.landmark][side];
  return config.signal === 'peak_height'
    ? peakHeightSignal(frames, config.limbSet, side, idx)
    : excursionSignal(frames, config.limbSet, side, idx);
}

/**
 * Below this relative margin, the pick is not trusted. Was 1%, raised to 5%:
 * `free-throw-woman-right` (~3.8-4.8% depending on trim) and
 * `free-throw-woman-left3` (~2.2%) both cleared 1% yet flipped sides between
 * Python and iOS extraction of the same clip. Every other real clip measured
 * lands at 16%+, so 5% has headroom on both sides. See
 * ondevice-parity-findings.md for the full clip-by-clip numbers, including
 * why a multi-signal vote was tried and rejected (it breaks `free-throw-back`,
 * which is correctly meant to abstain).
 */
export const CONFIDENCE_MARGIN_RATIO = 0.05;

/** Classifies the two raw signals into a `LateralityMargin`. The signal
 * functions (`peakHeightSignal`/`excursionSignal`/`angularVelocitySignal`)
 * return `-Infinity` when they never saw a confidently-tracked frame on that
 * side, so "non-finite" is precisely "this limb was never a real candidate".
 *
 * Two signals that are both finite but exactly zero produce a `marginRatio` of
 * 0 rather than a divide-by-zero: they ARE comparable, they just happen to be
 * indistinguishable, which is a thin margin rather than an absence of data. */
function classifyMargin(left: number, right: number): LateralityMargin {
  const leftFinite = Number.isFinite(left);
  const rightFinite = Number.isFinite(right);
  if (leftFinite !== rightFinite) return { basis: 'single_limb' };
  if (!leftFinite) return { basis: 'no_evidence' };
  const denom = Math.max(Math.abs(left), Math.abs(right));
  return { basis: 'both_limbs', marginRatio: denom === 0 ? 0 : Math.abs(left - right) / denom };
}

/** The only place that decides whether a margin clears the bar. Kept beside
 * `classifyMargin` so the mapping from basis to confidence is visible in one
 * place: a single tracked limb is confident by construction (no competing
 * candidate), no evidence never is, and two limbs are judged on the ratio. */
function isConfident(margin: LateralityMargin): boolean {
  switch (margin.basis) {
    case 'single_limb': return true;
    case 'no_evidence': return false;
    case 'both_limbs': return margin.marginRatio >= CONFIDENCE_MARGIN_RATIO;
    // Unreachable in practice: resolveLaterality returns before calling
    // isConfident for bilateral_symmetric (see its early-return branch,
    // which hardcodes confident: true directly). Handled here only so the
    // switch stays exhaustive over LateralityMargin['basis'].
    case 'not_applicable': return true;
    case 'swing_rotation': return Math.abs(margin.rotationRadians) >= MIN_STANCE_ROTATION_RADIANS;
  }
}

/**
 * Below this much rotation (about 57 degrees) the swing's direction is not
 * trusted. Measured top-to-follow-through (swing.ts's `swingRotation`) on
 * every real golf clip available, 2026-09-14: right-handed +2.73 to +4.68
 * (5 organic phone clips and all 5 production reference extractions,
 * which include both tour fixtures), left-handed -2.45 to -4.19 (7 organic
 * phone clips). 1.0 leaves ~2.5x headroom under the weakest real swing
 * while still refusing a clip whose "swing" barely turned (a half-swing, a
 * practice waggle mistaken for the swing).
 */
export const MIN_STANCE_ROTATION_RADIANS = 1.0;

/** The margin half of a LateralityResult, as its own object - every variant
 * keeps its own fields, so a caller can't drop `marginRatio` or
 * `rotationRadians` by rebuilding it by hand. */
export function marginOf(result: LateralityResult): LateralityMargin {
  switch (result.basis) {
    case 'both_limbs': return { basis: 'both_limbs', marginRatio: result.marginRatio };
    case 'swing_rotation': return { basis: 'swing_rotation', rotationRadians: result.rotationRadians };
    default: return { basis: result.basis };
  }
}

/**
 * Resolves which side is the working limb from a declared per-skill config,
 * replacing the old visibility-based `pickShootingSide` (retired - see
 * docs/decisions/0003-laterality-model.md). Motion-based rather than
 * visibility-based as the PRIMARY signal, so it generalizes across
 * skills/limb sets without needing to know the camera azimuth - but every
 * signal is still gated by tracking confidence first (see
 * `CONFIDENCE_LANDMARKS`'s doc comment), because an occluded limb's
 * position estimate is frequently noise, not signal, and naive motion
 * measures have no defense against noise that happens to look extreme.
 *
 * `dominant_limb`: the side whose declared signal is larger wins. Ties
 * (including the degenerate case where neither side was confidently tracked
 * anywhere, both signals `-Infinity`) go to `right`, matching the old
 * function's tie-break convention - but a caller MUST check `confident`
 * before trusting `side` at all; a tie or a near-tie is exactly the case
 * `confident: false` exists to flag.
 */
export function resolveLaterality(frames: FrameLandmarks[], config: LateralityConfig): LateralityResult {
  if (config.model === 'bilateral_symmetric') {
    // Returns early, before any frame is inspected: this model asserts that
    // no metric depends on which limb is which, so there is nothing to
    // measure and nothing that could fail. `side` is still 'right' rather
    // than null - every downstream consumer (stills rendering, the overlay,
    // pose_extractions.shooting_side) requires a Side, and widening all of
    // them to null for a skill that never reads the value would be churn
    // with no reader. The real fact lives in `basis` (LateralityResult is a
    // flattened intersection of LateralityResultBase and LateralityMargin -
    // there is no nested `margin` property, matching every other branch of
    // this function, which spreads `...margin` rather than nesting it).
    return { side: 'right', confident: true, leftSignal: null, rightSignal: null, basis: 'not_applicable' };
  }
  if (config.model === 'stance_handedness') {
    return resolveStanceHandedness(frames);
  }
  if (config.model !== 'dominant_limb') {
    throw new Error(`resolveLaterality: unknown model "${config.model}" (docs/decisions/0003-laterality-model.md)`);
  }
  if (config.signals && config.signals.length > 0) return resolveCombined(frames, config, config.signals);
  const leftSignal = computeSignal(frames, config, 'left');
  const rightSignal = computeSignal(frames, config, 'right');
  const margin = classifyMargin(leftSignal, rightSignal);
  return {
    // Compared on the RAW signals, before the -Infinity -> null conversion
    // below: -Infinity orders correctly against a real signal, null does not.
    // Both -Infinity ties to 'right', matching the retired pickShootingSide.
    side: rightSignal >= leftSignal ? 'right' : 'left',
    leftSignal: Number.isFinite(leftSignal) ? leftSignal : null,
    rightSignal: Number.isFinite(rightSignal) ? rightSignal : null,
    confident: isConfident(margin),
    ...margin,
  };
}

/**
 * `stance_handedness` (golf): right-handed or left-handed, from which way
 * the swing turns. `side` is 'right' for a right-handed golfer, 'left' for
 * a left-handed one - measurements.ts mirrors the direction-sensitive
 * signals for 'left'.
 *
 * Two approaches that look reasonable and are wrong, both measured on the
 * 12 organic clips before this was written:
 *   - Where the hands are relative to the right shoulder at the top of the
 *     backswing: 6/12 wrong. It trusts MediaPipe's left/right labels, which
 *     are unreliable on a golfer seen from behind, and "the top" is itself
 *     easy to confuse with the finish, which is on the other side.
 *   - Which way the hands move across the screen in the downswing: 5/12
 *     wrong - that depends on where the camera stood, not on the golfer.
 * What works (all 19 real clips - 12 organic, 5 production reference
 * extractions, the 2 tour fixtures among them - and every mirrored copy
 * flips): the hands' rotation about the body's vertical axis in WORLD space
 * from the top of the backswing to the follow-through - see `swingRotation`
 * in swing.ts for why it is immune to both failures above, and to the
 * near-axis noise that broke its first version on a real tour clip.
 */
function resolveStanceHandedness(frames: FrameLandmarks[]): LateralityResult {
  const { samples, frameIdxs } = swingSamplesFromFrames(frames);
  if (samples.height.length < 3) {
    return { side: 'right', confident: false, leftSignal: null, rightSignal: null, basis: 'no_evidence' };
  }
  const events = detectSwing(samples);
  const rotationRadians = swingRotation(frames, frameIdxs[events.top]!, frameIdxs[events.followThroughPeak]!);
  const margin: LateralityMargin = { basis: 'swing_rotation', rotationRadians };
  return {
    side: rotationRadians >= 0 ? 'right' : 'left',
    leftSignal: null,
    rightSignal: null,
    confident: isConfident(margin),
    ...margin,
  };
}

/**
 * `dominant_limb` with `signals`: each signal votes with its signed margin
 * (right - left) / max(|right|, |left|), and the votes are summed. A signal
 * that could not be measured on both sides (too few tracked frames) casts no
 * vote rather than a biased one. The sum's magnitude is the confidence.
 * `leftSignal`/`rightSignal` report the first listed signal, for display.
 */
function resolveCombined(frames: FrameLandmarks[], config: LateralityConfig, signals: LateralitySignal[]): LateralityResult {
  let vote = 0;
  let voters = 0;
  let first: { left: number; right: number } | null = null;
  for (const signal of signals) {
    const one = { ...config, signal, signals: undefined };
    const left = computeSignal(frames, one, 'left');
    const right = computeSignal(frames, one, 'right');
    if (first === null) first = { left, right };
    if (!Number.isFinite(left) || !Number.isFinite(right)) continue;
    const denom = Math.max(Math.abs(left), Math.abs(right));
    vote += denom === 0 ? 0 : (right - left) / denom;
    voters++;
  }
  const margin: LateralityMargin = voters === 0
    ? { basis: 'no_evidence' }
    : { basis: 'both_limbs', marginRatio: Math.abs(vote) };
  const floor = config.minMarginRatio ?? CONFIDENCE_MARGIN_RATIO;
  return {
    side: vote >= 0 ? 'right' : 'left',
    leftSignal: first && Number.isFinite(first.left) ? first.left : null,
    rightSignal: first && Number.isFinite(first.right) ? first.right : null,
    confident: margin.basis === 'both_limbs' && margin.marginRatio >= floor,
    ...margin,
  };
}
