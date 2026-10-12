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
  /** The same previous detected frame's image landmarks (null alongside
   * `prevWorld`). Optional so hand-built args in tests need not carry it. */
  prevImage?: Landmark[] | null;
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

export function mirrorLandmark(j: number): number {
  // MediaPipe pairs left/right landmarks as (odd, even) from 1 to 32; 0 is the nose.
  return j === 0 ? 0 : j % 2 === 1 ? j + 1 : j - 1;
}

export const BODY_JUMP_LANDMARKS = [
  NOSE, L.LEFT_SHOULDER, L.RIGHT_SHOULDER, L.LEFT_ELBOW, L.RIGHT_ELBOW, L.LEFT_WRIST, L.RIGHT_WRIST,
  L.LEFT_HIP, L.RIGHT_HIP, L.LEFT_KNEE, L.RIGHT_KNEE, L.LEFT_ANKLE, L.RIGHT_ANKLE,
];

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
  // Same convention, for the hips. Volleyball's jump is the difference between
  // this at the plant and at contact: the hips are what leaves the ground, and
  // the wrists move for reasons that have nothing to do with the jump. Divide
  // by torsoLengthImage at the plant to get a height in torso lengths, which
  // survives the athlete being nearer or further from the camera.
  hipCenterHeightImage: ({ image }) => 1 - centerOf(image, L.LEFT_HIP, L.RIGHT_HIP)[1],
  torsoLengthImage: ({ image }) => {
    const [hx, hy] = centerOf(image, L.LEFT_HIP, L.RIGHT_HIP);
    const [sx, sy] = centerOf(image, L.LEFT_SHOULDER, L.RIGHT_SHOULDER);
    return Math.hypot(sx - hx, sy - hy);
  },
  // Tennis (stroke.ts). The racket wrist's height above the hip centre and
  // its x offset from it, in torso lengths - body-relative, so a player
  // moving across the frame or filmed from further away reads the same.
  // x is not mirrored for a left-hander: it is only differenced into a speed.
  wristHeightAboveHipsTorso: ({ image, side }) => {
    const [hx, hy] = centerOf(image, L.LEFT_HIP, L.RIGHT_HIP);
    const [sx, sy] = centerOf(image, L.LEFT_SHOULDER, L.RIGHT_SHOULDER);
    const wrist = image[armIdxs(side)[2]]!;
    return (hy - wrist[1]) / (Math.hypot(sx - hx, sy - hy) || 1e-6);
  },
  wristXFromHipsTorso: ({ image, side }) => {
    const [hx, hy] = centerOf(image, L.LEFT_HIP, L.RIGHT_HIP);
    const [sx, sy] = centerOf(image, L.LEFT_SHOULDER, L.RIGHT_SHOULDER);
    return (image[armIdxs(side)[2]]![0] - hx) / (Math.hypot(sx - hx, sy - hy) || 1e-6);
  },
  // Where the racket wrist is along the line through both shoulders, in
  // shoulder widths from their midpoint, positive toward the racket-arm
  // shoulder. WORLD space, horizontal plane only: it follows the torso's own
  // turn (a forehand carries the wrist from ~+1 at the backswing to below 0
  // at the finish; a one-handed backhand the other way), which no image-
  // plane measure can do for a player who faces the camera part-way through.
  wristAlongShoulders: ({ world, side }) => {
    const [s, , w] = armIdxs(side);
    const o = side === 'right' ? L.LEFT_SHOULDER : L.RIGHT_SHOULDER;
    const ax = world[s]![0] - world[o]![0];
    const az = world[s]![2] - world[o]![2];
    const widthSquared = ax * ax + az * az || 1e-6;
    const mx = (world[s]![0] + world[o]![0]) / 2;
    const mz = (world[s]![2] + world[o]![2]) / 2;
    return ((world[w]![0] - mx) * ax + (world[w]![2] - mz) * az) / widthSquared;
  },
  // The racket wrist's height above the hip centre in WORLD space, in torso
  // lengths (hip centre to shoulder centre, 3D). The reported counterpart of
  // `wristHeightAboveHipsTorso`, which is image-plane and so only fit for
  // locating phases (docs/PIPELINE.md 5.1): measured at the forehand finish
  // (2026-09-18), the image version read ~0.1 higher than this on the
  // elevated broadcast reference clips and the same on eye-level phone
  // clips - a camera offset worth a quarter of the band's width, in the
  // comparison between exactly those two. MediaPipe world y points down.
  wristHeightAboveHipsWorld: ({ world, side }) => {
    const hx = (world[L.LEFT_HIP]![0] + world[L.RIGHT_HIP]![0]) / 2;
    const hy = (world[L.LEFT_HIP]![1] + world[L.RIGHT_HIP]![1]) / 2;
    const hz = (world[L.LEFT_HIP]![2] + world[L.RIGHT_HIP]![2]) / 2;
    const sx = (world[L.LEFT_SHOULDER]![0] + world[L.RIGHT_SHOULDER]![0]) / 2;
    const sy = (world[L.LEFT_SHOULDER]![1] + world[L.RIGHT_SHOULDER]![1]) / 2;
    const sz = (world[L.LEFT_SHOULDER]![2] + world[L.RIGHT_SHOULDER]![2]) / 2;
    return (hy - world[armIdxs(side)[2]]![1]) / (Math.hypot(sx - hx, sy - hy, sz - hz) || 1e-6);
  },
  // The other two numbers stroke.ts needs to re-express `wristAlongShoulders`
  // against the shoulder line of ANOTHER frame: the direction that line
  // points in the horizontal plane (radians, world space, from the other
  // shoulder to the racket shoulder), and the wrist's offset perpendicular to
  // it (shoulder widths, positive 90 degrees counter-clockwise from the
  // line). Why a fixed line matters: a forehand carries the wrist across the
  // body largely by turning the trunk, and a shoulder line that turns with
  // the arm cancels that travel out - see stroke.ts `MIN_ACROSS_BODY`.
  shoulderYawWorld: ({ world, side }) => {
    const [s] = armIdxs(side);
    const o = side === 'right' ? L.LEFT_SHOULDER : L.RIGHT_SHOULDER;
    return Math.atan2(world[s]![2] - world[o]![2], world[s]![0] - world[o]![0]);
  },
  wristForwardOfShoulders: ({ world, side }) => {
    const [s, , w] = armIdxs(side);
    const o = side === 'right' ? L.LEFT_SHOULDER : L.RIGHT_SHOULDER;
    const ax = world[s]![0] - world[o]![0];
    const az = world[s]![2] - world[o]![2];
    const widthSquared = ax * ax + az * az || 1e-6;
    const mx = (world[s]![0] + world[o]![0]) / 2;
    const mz = (world[s]![2] + world[o]![2]) / 2;
    return ((world[w]![0] - mx) * -az + (world[w]![2] - mz) * ax) / widthSquared;
  },
  // How far the body jumped in the image since the previous detected frame:
  // the median displacement of 13 body landmarks, in torso lengths. A real
  // body in motion stays under ~0.05 per frame (the fastest tennis clip
  // measured, 0.04); an editing cut to another shot or player jumps 0.2-0.5
  // (stroke.ts). The median ignores a fast racket arm. 0 on the first frame.
  bodyJumpImage: ({ image, prevImage }) => {
    if (!prevImage) return 0;
    const [hx, hy] = centerOf(image, L.LEFT_HIP, L.RIGHT_HIP);
    const [sx, sy] = centerOf(image, L.LEFT_SHOULDER, L.RIGHT_SHOULDER);
    const torso = Math.hypot(sx - hx, sy - hy) || 1e-6;
    const medianMove = (pairedWith: (j: number) => number) => {
      const moves = BODY_JUMP_LANDMARKS
        .map((j) => Math.hypot(image[j]![0] - prevImage[pairedWith(j)]![0], image[j]![1] - prevImage[pairedWith(j)]![1]) / torso)
        .sort((a, b) => a - b);
      return moves[Math.floor(moves.length / 2)]!;
    };
    // A pose model that swaps left and right between two frames (common on
    // a player seen from behind) moves every paired landmark at once; that
    // is a tracking flip, not a cut, so take the smaller reading.
    return Math.min(medianMove((j) => j), medianMove(mirrorLandmark));
  },
  wristVisibility: ({ image, side }) => image[armIdxs(side)[2]]![3],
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
