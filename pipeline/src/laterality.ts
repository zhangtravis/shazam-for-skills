import type { FrameLandmarks, Side, WorldLandmark } from './types';
import { elbowAngle, kneeAngle } from './angles';
import * as L from './landmarks';

/** See docs/decisions/0003-laterality-model.md. Only `dominant_limb` has a
 * downstream consumer today (basketball is the only skill) - the other two
 * are declared so a skill config can name them, but `resolveLaterality`
 * throws on them rather than guessing at an implementation nothing exercises
 * yet. */
export type LateralityModel = 'dominant_limb' | 'bilateral_symmetric' | 'stance_handedness';
export type LimbSet = 'arms' | 'legs';
export type LateralitySignal = 'peak_height' | 'excursion' | 'angular_velocity';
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
}

export interface LateralityResult {
  side: Side;
  leftSignal: number;
  rightSignal: number;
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

/** World y is y-down (see types.ts), so physically higher is a SMALLER y -
 * negate the minimum so "larger signal = more dominant limb" holds
 * uniformly across every signal type, not just this one. */
function peakHeightSignal(frames: FrameLandmarks[], limbSet: LimbSet, side: Side, landmarkIdx: number): number {
  const points = confidentWorldPoints(frames, limbSet, side, landmarkIdx);
  if (points.length === 0) return -Infinity;
  return -Math.min(...points.map((p) => p[1]));
}

/** Total range of motion (the 3D diagonal of the landmark's bounding box
 * across the clip), not path length - a bounding-box range is far less
 * sensitive to jitter inflating the number than summing frame-to-frame
 * displacement would be. */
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
 * frame to a noisy one. */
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

function computeSignal(frames: FrameLandmarks[], config: LateralityConfig, side: Side): number {
  if (config.signal === 'angular_velocity') return angularVelocitySignal(frames, config.limbSet, side);
  const idx = POSITION_LANDMARK_INDEX[config.landmark][side];
  return config.signal === 'peak_height'
    ? peakHeightSignal(frames, config.limbSet, side, idx)
    : excursionSignal(frames, config.limbSet, side, idx);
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
 * function's tie-break convention.
 */
export function resolveLaterality(frames: FrameLandmarks[], config: LateralityConfig): LateralityResult {
  if (config.model !== 'dominant_limb') {
    throw new Error(
      `resolveLaterality: model "${config.model}" is declared in docs/decisions/0003-laterality-model.md but not yet implemented - no skill uses it today, so there is nothing to validate an implementation against. Only "dominant_limb" is supported.`,
    );
  }
  const leftSignal = computeSignal(frames, config, 'left');
  const rightSignal = computeSignal(frames, config, 'right');
  return { side: rightSignal >= leftSignal ? 'right' : 'left', leftSignal, rightSignal };
}
