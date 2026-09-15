import { elbowAngle, kneeAngle, elbowFlare, stanceWidthRatio, wristYImage, armExtension, wristSpeed } from './angles';
import { minVisibility } from './features';
import * as L from './landmarks';
import type { Landmark, Side, WorldLandmark } from './types';

export interface MeasurementArgs {
  world: WorldLandmark[];
  image: Landmark[];
  side: Side;
  params: Record<string, string | number>;
  /** The previous DETECTED frame's world landmarks, or null for the first
   * detected frame in the clip (or when there is no prior detection to
   * compare against) - null means "no motion history", not "at frame
   * zero". Only a velocity-style measurement (wristSpeed) reads this;
   * every other measurement ignores it, same as `params` for one that
   * takes no parameters. */
  prevWorld: WorldLandmark[] | null;
  /** Elapsed time, in seconds, since `prevWorld` was captured - the TRUE
   * gap since the last detected frame, not a fixed 1/fps, so a dropped-
   * detection frame widens this instead of understating it. 0 when
   * `prevWorld` is null. */
  dtSeconds: number;
}

export type MeasurementFn = (args: MeasurementArgs) => number;

function armIdxs(side: Side): [number, number, number] {
  return side === 'right'
    ? [L.RIGHT_SHOULDER, L.RIGHT_ELBOW, L.RIGHT_WRIST]
    : [L.LEFT_SHOULDER, L.LEFT_ELBOW, L.LEFT_WRIST];
}

function legIdxs(side: Side): [number, number, number] {
  return side === 'right'
    ? [L.RIGHT_HIP, L.RIGHT_KNEE, L.RIGHT_ANKLE]
    : [L.LEFT_HIP, L.LEFT_KNEE, L.LEFT_ANKLE];
}

// landmarks.ts has no NOSE constant (basketball never needed it) - 0 is the
// fixed MediaPipe Pose index, same provenance as every other index in L.
const NOSE = 0;

function mirrorXFor(side: Side, x: number): number {
  return side === 'left' ? 1 - x : x;
}

function centerOf(image: Landmark[], a: number, b: number): [number, number] {
  return [(image[a]![0] + image[b]![0]) / 2, (image[a]![1] + image[b]![1]) / 2];
}

/**
 * The fixed library a skill selects from. Every entry delegates to the
 * existing angles.ts/features.ts implementation rather than reimplementing
 * it: basketball's byte-identical output depends on these being the same
 * code path, and a reimplementation would be a second source of truth for
 * the same maths.
 *
 * armVisibility/legVisibility/stanceVisibility mirror the landmark sets
 * features.ts:34-36 uses to compute FrameFeatures.armVisibility/
 * legVisibility/stanceVisibility - they are named functions, not a general
 * landmark-set DSL, by deliberate decision (see task-3-brief.md).
 */
export const MEASUREMENTS: Record<string, MeasurementFn> = {
  elbowAngle: ({ world, side }) => elbowAngle(world, side),
  kneeAngle: ({ world, side }) => kneeAngle(world, side),
  elbowFlare: ({ world, side }) => elbowFlare(world, side),
  stanceWidthRatio: ({ world }) => stanceWidthRatio(world),
  wristYImage: ({ image, side }) => wristYImage(image, side),
  armExtension: ({ world, side }) => armExtension(world, side),
  wristSpeed: ({ world, side, prevWorld, dtSeconds }) => wristSpeed(prevWorld, world, side, dtSeconds),
  armVisibility: ({ image, side }) => minVisibility(image, armIdxs(side)),
  legVisibility: ({ image, side }) => minVisibility(image, legIdxs(side)),
  stanceVisibility: ({ image }) =>
    minVisibility(image, [L.LEFT_ANKLE, L.RIGHT_ANKLE, L.LEFT_SHOULDER, L.RIGHT_SHOULDER]),

  // Golf (task 5): six new frame-signal measurements. All image-plane -
  // world-space would rotate with camera-relative body orientation, but
  // down-the-line golf framing puts toward/away-from-ball and vertical in
  // the image plane, which is what a posture/tilt measure needs here.
  //
  // Angle between the hip-centre -> shoulder-centre segment and vertical, in
  // the image plane.
  spineTiltFromVertical: ({ image }) => {
    const [hx, hy] = centerOf(image, L.LEFT_HIP, L.RIGHT_HIP);
    const [sx, sy] = centerOf(image, L.LEFT_SHOULDER, L.RIGHT_SHOULDER);
    return (Math.atan2(Math.abs(sx - hx), Math.abs(hy - sy)) * 180) / Math.PI;
  },
  // Both are read as displacements from address (earlyExtension, headSway),
  // whose sign means "toward the ball". Filmed down the line, a right-
  // handed golfer's ball sits screen-right and a left-handed golfer's
  // screen-left - verified on all 12 organic clips (5 right, 7 left) - so a
  // left-handed stance (laterality.ts's `stance_handedness` resolves
  // side: 'left') is mirrored to 1 - x. Every skill's reference band is
  // then comparable across handedness, and a lefty's early extension no
  // longer reads as its opposite (#50).
  hipCenterXImage: ({ image, side }) => mirrorXFor(side, centerOf(image, L.LEFT_HIP, L.RIGHT_HIP)[0]),
  noseXImage: ({ image, side }) => mirrorXFor(side, image[NOSE]![0]),
  // Not mirrored: only ever differenced into a speed (swing.ts), where the
  // direction is irrelevant.
  wristCenterXImage: ({ image }) => centerOf(image, L.LEFT_WRIST, L.RIGHT_WRIST)[0],
  // Up-positive on purpose: image y grows downward, and a "height" that
  // shrinks as the hands rise is a trap for coaching copy. Phase detection
  // swaps min/max to match.
  wristCenterHeightImage: ({ image }) => 1 - centerOf(image, L.LEFT_WRIST, L.RIGHT_WRIST)[1],
  torsoLengthImage: ({ image }) => {
    const [hx, hy] = centerOf(image, L.LEFT_HIP, L.RIGHT_HIP);
    const [sx, sy] = centerOf(image, L.LEFT_SHOULDER, L.RIGHT_SHOULDER);
    return Math.hypot(sx - hx, sy - hy);
  },
  // A real tracking-quality signal for MetricDecl.visibility, in the 0..1
  // range bestVisibleFrameNear's MIN_VISIBILITY threshold expects - see this
  // file's module doc and task-5-brief.md for why torsoLengthImage cannot
  // fill that role.
  torsoVisibility: ({ image }) =>
    minVisibility(image, [L.LEFT_SHOULDER, L.RIGHT_SHOULDER, L.LEFT_HIP, L.RIGHT_HIP]),
};

export function resolveMeasurement(fn: string): MeasurementFn {
  const f = MEASUREMENTS[fn];
  if (!f) {
    throw new Error(
      `unknown measurement function "${fn}" - declared in a skill file but not in MEASUREMENTS ` +
        `(pipeline/src/measurements.ts). Available: ${Object.keys(MEASUREMENTS).join(', ')}`,
    );
  }
  return f;
}
