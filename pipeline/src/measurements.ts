import { elbowAngle, kneeAngle, elbowFlare, stanceWidthRatio, wristYImage } from './angles';
import { minVisibility } from './features';
import * as L from './landmarks';
import type { Landmark, Side, WorldLandmark } from './types';

export interface MeasurementArgs {
  world: WorldLandmark[];
  image: Landmark[];
  side: Side;
  params: Record<string, string | number>;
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
  armVisibility: ({ image, side }) => minVisibility(image, armIdxs(side)),
  legVisibility: ({ image, side }) => minVisibility(image, legIdxs(side)),
  stanceVisibility: ({ image }) =>
    minVisibility(image, [L.LEFT_ANKLE, L.RIGHT_ANKLE, L.LEFT_SHOULDER, L.RIGHT_SHOULDER]),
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
