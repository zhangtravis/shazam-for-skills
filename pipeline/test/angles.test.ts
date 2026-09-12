import { describe, expect, it } from 'vitest';
import { jointAngle, elbowAngle, kneeAngle, elbowFlare, stanceWidthRatio, armExtension } from '../src/angles';
import * as L from '../src/landmarks';
import { makeWorldLandmarks } from './fixtures';

describe('jointAngle', () => {
  it('measures a right angle as 90 degrees', () => {
    // vertex at origin, one ray along +x, one along +y
    const angle = jointAngle([1, 0, 0], [0, 0, 0], [0, 1, 0]);
    expect(angle).toBeCloseTo(90, 5);
  });

  it('measures a straight line as 180 degrees', () => {
    const angle = jointAngle([-1, 0, 0], [0, 0, 0], [1, 0, 0]);
    expect(angle).toBeCloseTo(180, 5);
  });

  it('measures a fully folded joint as 0 degrees', () => {
    const angle = jointAngle([1, 0, 0], [0, 0, 0], [1, 0, 0]);
    expect(angle).toBeCloseTo(0, 5);
  });

  it('returns NaN for a degenerate (zero-length) segment rather than throwing', () => {
    const angle = jointAngle([0, 0, 0], [0, 0, 0], [1, 0, 0]);
    expect(Number.isNaN(angle)).toBe(true);
  });
});

describe('elbowAngle / kneeAngle', () => {
  it('reads the correct landmarks for each side', () => {
    const world = makeWorldLandmarks({
      [L.RIGHT_SHOULDER]: [0, 0, 0],
      [L.RIGHT_ELBOW]: [1, 0, 0],
      [L.RIGHT_WRIST]: [1, 1, 0],
      // left side deliberately different, to prove side selection matters
      [L.LEFT_SHOULDER]: [0, 0, 0],
      [L.LEFT_ELBOW]: [1, 0, 0],
      [L.LEFT_WRIST]: [2, 0, 0], // straight line -> 180
    });
    expect(elbowAngle(world, 'right')).toBeCloseTo(90, 5);
    expect(elbowAngle(world, 'left')).toBeCloseTo(180, 5);
  });

  it('computes knee angle from hip-knee-ankle', () => {
    const world = makeWorldLandmarks({
      [L.RIGHT_HIP]: [0, 0, 0],
      [L.RIGHT_KNEE]: [0, 1, 0],
      [L.RIGHT_ANKLE]: [1, 1, 0],
    });
    expect(kneeAngle(world, 'right')).toBeCloseTo(90, 5);
  });
});

describe('elbowFlare - the sign-convention trap (docs/PIPELINE.md §3)', () => {
  it('reports near-0 for an arm raised straight overhead', () => {
    // world-space is y-down: raised overhead means elbow has SMALLER
    // (more negative) y than the shoulder.
    const world = makeWorldLandmarks({
      [L.RIGHT_SHOULDER]: [0, 0, 0],
      [L.RIGHT_ELBOW]: [0, -1, 0],
    });
    expect(elbowFlare(world, 'right')).toBeCloseTo(0, 5);
  });

  it('reports near-180 for an arm hanging straight down at the side', () => {
    const world = makeWorldLandmarks({
      [L.RIGHT_SHOULDER]: [0, 0, 0],
      [L.RIGHT_ELBOW]: [0, 1, 0], // larger y = lower physically
    });
    expect(elbowFlare(world, 'right')).toBeCloseTo(180, 5);
  });

  it('reports ~90 for an arm held straight out horizontally', () => {
    const world = makeWorldLandmarks({
      [L.RIGHT_SHOULDER]: [0, 0, 0],
      [L.RIGHT_ELBOW]: [1, 0, 0],
    });
    expect(elbowFlare(world, 'right')).toBeCloseTo(90, 5);
  });
});

describe('stanceWidthRatio', () => {
  it('is scale-invariant - a ratio, not an absolute distance', () => {
    const narrow = makeWorldLandmarks({
      [L.LEFT_ANKLE]: [-0.5, 0, 0],
      [L.RIGHT_ANKLE]: [0.5, 0, 0],
      [L.LEFT_SHOULDER]: [-1, 0, 0],
      [L.RIGHT_SHOULDER]: [1, 0, 0],
    });
    // ankle distance 1, shoulder distance 2 -> ratio 0.5, regardless of
    // absolute units (meters vs. any other scale)
    expect(stanceWidthRatio(narrow)).toBeCloseTo(0.5, 5);

    const scaledUp = makeWorldLandmarks({
      [L.LEFT_ANKLE]: [-5, 0, 0],
      [L.RIGHT_ANKLE]: [5, 0, 0],
      [L.LEFT_SHOULDER]: [-10, 0, 0],
      [L.RIGHT_SHOULDER]: [10, 0, 0],
    });
    expect(stanceWidthRatio(scaledUp)).toBeCloseTo(0.5, 5);
  });
});

describe('armExtension', () => {
  it('is zero when the wrist sits on the shoulder', () => {
    const world = makeWorldLandmarks({
      [L.RIGHT_SHOULDER]: [0, 0, 0],
      [L.RIGHT_WRIST]: [0, 0, 0],
    });
    expect(armExtension(world, 'right')).toBeCloseTo(0, 5);
  });

  it('reports the straight-line wrist-to-shoulder distance regardless of direction', () => {
    // A tennis forehand's contact point is not distinguishable from a single
    // joint angle (docs/PIPELINE.md - reaching forward and reaching overhead
    // during a loopy backswing can read as similar elbow angles). Distance
    // from the shoulder is direction-agnostic on purpose: "how far the arm
    // reached away from the body," not which way it reached.
    const world = makeWorldLandmarks({
      [L.RIGHT_SHOULDER]: [0, 0, 0],
      [L.RIGHT_WRIST]: [3, 4, 0],
    });
    expect(armExtension(world, 'right')).toBeCloseTo(5, 5);
  });

  it('resolves the declared side independently of the other arm', () => {
    const world = makeWorldLandmarks({
      [L.LEFT_SHOULDER]: [0, 0, 0],
      [L.LEFT_WRIST]: [0, 1, 0],
      [L.RIGHT_SHOULDER]: [0, 0, 0],
      [L.RIGHT_WRIST]: [0, 10, 0],
    });
    expect(armExtension(world, 'left')).toBeCloseTo(1, 5);
    expect(armExtension(world, 'right')).toBeCloseTo(10, 5);
  });
});
