import { describe, expect, it } from 'vitest';
import { MEASUREMENTS, resolveMeasurement } from '../src/measurements';
import { elbowAngle, kneeAngle, elbowFlare, stanceWidthRatio } from '../src/angles';
import { minVisibility } from '../src/features';
import * as L from '../src/landmarks';
import { REAL_WORLD_FRAME, makeImageLandmarks } from './fixtures';

// The library must be a re-export, not a reimplementation. Byte-identity for
// basketball depends on these returning exactly what angles.ts/features.ts
// already return.
describe('MEASUREMENTS registry', () => {
  it('exposes every function the basketball skill declares', () => {
    for (const n of [
      'elbowAngle', 'kneeAngle', 'elbowFlare', 'stanceWidthRatio', 'wristYImage',
      'armVisibility', 'legVisibility', 'stanceVisibility',
    ]) {
      expect(typeof MEASUREMENTS[n]).toBe('function');
    }
  });

  it('elbowAngle matches angles.ts exactly', () => {
    const world = REAL_WORLD_FRAME;
    expect(MEASUREMENTS.elbowAngle!({ world, image: [], side: 'right', params: {} }))
      .toBe(elbowAngle(world, 'right'));
  });

  it('kneeAngle matches angles.ts exactly', () => {
    const world = REAL_WORLD_FRAME;
    expect(MEASUREMENTS.kneeAngle!({ world, image: [], side: 'right', params: {} }))
      .toBe(kneeAngle(world, 'right'));
  });

  it('elbowFlare matches angles.ts exactly', () => {
    const world = REAL_WORLD_FRAME;
    expect(MEASUREMENTS.elbowFlare!({ world, image: [], side: 'left', params: {} }))
      .toBe(elbowFlare(world, 'left'));
  });

  it('stanceWidthRatio matches angles.ts exactly', () => {
    const world = REAL_WORLD_FRAME;
    expect(MEASUREMENTS.stanceWidthRatio!({ world, image: [], side: 'right', params: {} }))
      .toBe(stanceWidthRatio(world));
  });

  it('throws a pointed error for an unknown function name', () => {
    expect(() => resolveMeasurement('noSuchFunction')).toThrow(/unknown measurement function/);
  });

  describe('visibility functions - mirror features.ts:34-36 exactly', () => {
    const image = makeImageLandmarks({
      [L.RIGHT_SHOULDER]: [0, 0, 0, 0.9],
      [L.RIGHT_ELBOW]: [0, 0, 0, 0.4],
      [L.RIGHT_WRIST]: [0, 0, 0, 0.7],
      [L.LEFT_SHOULDER]: [0, 0, 0, 0.6],
      [L.LEFT_ELBOW]: [0, 0, 0, 0.95],
      [L.LEFT_WRIST]: [0, 0, 0, 0.99],
      [L.RIGHT_HIP]: [0, 0, 0, 0.8],
      [L.RIGHT_KNEE]: [0, 0, 0, 0.3],
      [L.RIGHT_ANKLE]: [0, 0, 0, 0.85],
      [L.LEFT_HIP]: [0, 0, 0, 0.5],
      [L.LEFT_KNEE]: [0, 0, 0, 0.55],
      [L.LEFT_ANKLE]: [0, 0, 0, 0.6],
    });

    it('armVisibility matches minVisibility over shoulder/elbow/wrist for the given side', () => {
      expect(MEASUREMENTS.armVisibility!({ world: [], image, side: 'right', params: {} }))
        .toBe(minVisibility(image, [L.RIGHT_SHOULDER, L.RIGHT_ELBOW, L.RIGHT_WRIST]));
      expect(MEASUREMENTS.armVisibility!({ world: [], image, side: 'right', params: {} })).toBe(0.4);

      expect(MEASUREMENTS.armVisibility!({ world: [], image, side: 'left', params: {} }))
        .toBe(minVisibility(image, [L.LEFT_SHOULDER, L.LEFT_ELBOW, L.LEFT_WRIST]));
      expect(MEASUREMENTS.armVisibility!({ world: [], image, side: 'left', params: {} })).toBe(0.6);
    });

    it('legVisibility matches minVisibility over hip/knee/ankle for the given side', () => {
      expect(MEASUREMENTS.legVisibility!({ world: [], image, side: 'right', params: {} }))
        .toBe(minVisibility(image, [L.RIGHT_HIP, L.RIGHT_KNEE, L.RIGHT_ANKLE]));
      expect(MEASUREMENTS.legVisibility!({ world: [], image, side: 'right', params: {} })).toBe(0.3);

      expect(MEASUREMENTS.legVisibility!({ world: [], image, side: 'left', params: {} }))
        .toBe(minVisibility(image, [L.LEFT_HIP, L.LEFT_KNEE, L.LEFT_ANKLE]));
      expect(MEASUREMENTS.legVisibility!({ world: [], image, side: 'left', params: {} })).toBe(0.5);
    });

    it('stanceVisibility matches minVisibility over both ankles and both shoulders, side-independent', () => {
      const expected = minVisibility(image, [L.LEFT_ANKLE, L.RIGHT_ANKLE, L.LEFT_SHOULDER, L.RIGHT_SHOULDER]);
      expect(MEASUREMENTS.stanceVisibility!({ world: [], image, side: 'right', params: {} })).toBe(expected);
      expect(MEASUREMENTS.stanceVisibility!({ world: [], image, side: 'left', params: {} })).toBe(expected);
      expect(MEASUREMENTS.stanceVisibility!({ world: [], image, side: 'right', params: {} })).toBe(0.6);
    });
  });
});

describe('golf measurements', () => {
  // A synthetic upright figure: shoulders at y=0.4, hips at y=0.6, both
  // centred on x=0.5. Vertical spine, so tilt is 0.
  function figure(overrides: Partial<Record<number, [number, number]>> = {}) {
    const pts: [number, number][] = Array.from({ length: 33 }, () => [0.5, 0.5]);
    pts[11] = [0.45, 0.4]; pts[12] = [0.55, 0.4];
    pts[23] = [0.45, 0.6]; pts[24] = [0.55, 0.6];
    pts[0] = [0.5, 0.3];
    for (const [k, v] of Object.entries(overrides)) pts[Number(k)] = v as [number, number];
    return pts.map(([x, y]) => [x, y, 0, 1]);
  }
  const call = (fn: string, image: any) => resolveMeasurement(fn)({ world: [], image, side: 'right', params: {} });

  it('spineTiltFromVertical is 0 for a vertical spine', () => {
    expect(call('spineTiltFromVertical', figure())).toBeCloseTo(0, 5);
  });

  it('spineTiltFromVertical is 45 degrees when horizontal offset equals vertical', () => {
    // shoulders moved 0.2 forward in x over the same 0.2 of y
    const img = figure({ 11: [0.65, 0.4], 12: [0.75, 0.4] });
    expect(call('spineTiltFromVertical', img)).toBeCloseTo(45, 4);
  });

  // The 0deg and 45deg cases above both happen to have symmetric args to
  // atan2 (0 vs 0.2, and 0.2 vs 0.2) - a swapped-argument bug produces 0 or
  // 45 in the 0deg case (0 -> 90, so that one DOES catch it) but 45 -> 45 in
  // the symmetric 45deg case (atan2(0.2,0.2) === atan2(0.2,0.2)), so the
  // 45deg assertion alone would not catch an atan2(y,x) vs atan2(x,y) swap.
  // This case uses unequal x/y offsets so the two orderings diverge.
  it('spineTiltFromVertical distinguishes the horizontal axis from the vertical one (unequal offsets)', () => {
    // shoulders moved 0.1 in x over 0.2 of y: atan2(0.1, 0.2) in degrees.
    const img = figure({ 11: [0.55, 0.4], 12: [0.65, 0.4] });
    expect(call('spineTiltFromVertical', img)).toBeCloseTo(26.56505118, 5);
  });

  it('wristCenterHeightImage is larger when the hands are higher', () => {
    const low = figure({ 15: [0.5, 0.8], 16: [0.5, 0.8] });
    const high = figure({ 15: [0.5, 0.2], 16: [0.5, 0.2] });
    expect(call('wristCenterHeightImage', high)).toBeGreaterThan(call('wristCenterHeightImage', low));
    expect(call('wristCenterHeightImage', high)).toBeCloseTo(0.8, 5);
  });

  it('torsoLengthImage measures hip centre to shoulder centre', () => {
    expect(call('torsoLengthImage', figure())).toBeCloseTo(0.2, 5);
  });

  // The default figure has shoulders and hips on the same x (0.5), so
  // Math.hypot(0, 0.2) === Math.abs(0.2): a broken implementation that only
  // ever measured the y-difference (dropping the x term entirely) would
  // still pass the assertion above. This case gives hips and shoulders
  // different x centres so the x term is load-bearing.
  it('torsoLengthImage includes the horizontal offset, not just vertical', () => {
    // shoulders centred at x=0.4 (0.35/0.45), hips centred at x=0.5 (0.45/0.55):
    // dx=0.1, dy=0.2 -> hypot = sqrt(0.01 + 0.04) = sqrt(0.05).
    const img = figure({ 11: [0.35, 0.4], 12: [0.45, 0.4] });
    expect(call('torsoLengthImage', img)).toBeCloseTo(Math.sqrt(0.05), 5);
  });

  it('torsoVisibility is a 0..1 tracking score, not a length', () => {
    // Guards the trap this signal exists to avoid: MetricDecl.visibility is
    // compared against MIN_VISIBILITY (0.5), so it must be a visibility, not
    // a distance. Landmark tuples are [x, y, z, visibility].
    const img = figure();
    expect(call('torsoVisibility', img)).toBeGreaterThan(0.5);
    const occluded = figure().map((p, i) => ([11, 12, 23, 24].includes(i) ? [p[0], p[1], p[2], 0.1] : p));
    expect(call('torsoVisibility', occluded)).toBeCloseTo(0.1, 5);
  });

  // The all-four-occluded case above doesn't prove hips are actually read:
  // shoulders alone occluded to 0.1 already forces the min to 0.1, so an
  // implementation that silently substitutes some other landmark for the
  // hips (e.g. an elbow, which stays at the default visibility of 1 in this
  // figure) would still pass it. This isolates the hips: only 23/24 are
  // occluded, shoulders stay at full visibility, so 0.1 can only come from
  // the hips actually being read.
  it('torsoVisibility is driven by the hips too, not just the shoulders', () => {
    const hipsOnlyOccluded = figure().map((p, i) => ([23, 24].includes(i) ? [p[0], p[1], p[2], 0.1] : p));
    expect(call('torsoVisibility', hipsOnlyOccluded)).toBeCloseTo(0.1, 5);
  });

  it('hipCenterXImage and noseXImage read the right landmarks', () => {
    expect(call('hipCenterXImage', figure({ 23: [0.3, 0.6], 24: [0.5, 0.6] }))).toBeCloseTo(0.4, 5);
    expect(call('noseXImage', figure({ 0: [0.42, 0.3] }))).toBeCloseTo(0.42, 5);
  });

  it('hipCenterHeightImage is up-positive, like wristCenterHeightImage', () => {
    // Hips at image y 0.6 are 0.4 up from the bottom of the frame.
    expect(call('hipCenterHeightImage', figure({ 23: [0.3, 0.6], 24: [0.5, 0.6] }))).toBeCloseTo(0.4, 5);
  });

  it('hipCenterHeightImage grows as the athlete leaves the ground', () => {
    const standing = call('hipCenterHeightImage', figure({ 23: [0.4, 0.70], 24: [0.5, 0.70] }));
    const airborne = call('hipCenterHeightImage', figure({ 23: [0.4, 0.45], 24: [0.5, 0.45] }));
    expect(airborne).toBeGreaterThan(standing);
  });
});

describe('tennis stroke measurements (stroke.ts)', () => {
  // Torso 0.2 tall: shoulders at y 0.4, hips at y 0.6.
  function body(overrides: Partial<Record<number, [number, number]>> = {}) {
    const pts: [number, number][] = Array.from({ length: 33 }, () => [0.5, 0.5]);
    pts[11] = [0.45, 0.4]; pts[12] = [0.55, 0.4];
    pts[23] = [0.45, 0.6]; pts[24] = [0.55, 0.6];
    pts[13] = [0.4, 0.5]; pts[14] = [0.6, 0.5];
    pts[15] = [0.4, 0.6]; pts[16] = [0.6, 0.6];
    pts[25] = [0.45, 0.8]; pts[26] = [0.55, 0.8]; pts[27] = [0.45, 1]; pts[28] = [0.55, 1];
    pts[0] = [0.5, 0.3];
    for (const [k, v] of Object.entries(overrides)) pts[Number(k)] = v as [number, number];
    return pts.map(([x, y]) => [x, y, 0, 1] as [number, number, number, number]);
  }

  it('wristHeightAboveHipsTorso is in torso lengths above the hip centre, per racket side', () => {
    const image = body({ 16: [0.6, 0.5], 15: [0.4, 0.7] });
    expect(resolveMeasurement('wristHeightAboveHipsTorso')({ world: [], image, side: 'right', params: {} })).toBeCloseTo(0.5, 5);
    expect(resolveMeasurement('wristHeightAboveHipsTorso')({ world: [], image, side: 'left', params: {} })).toBeCloseTo(-0.5, 5);
  });

  it('wristAlongShoulders is +1 at one shoulder width out on the racket side, -1 on the other', () => {
    const world = Array.from({ length: 33 }, () => [0, 0, 0] as [number, number, number]);
    world[L.LEFT_SHOULDER] = [-0.2, -0.5, 0];
    world[L.RIGHT_SHOULDER] = [0.2, -0.5, 0];
    world[L.RIGHT_WRIST] = [0.4, 0, 0.3];
    world[L.LEFT_WRIST] = [0.4, 0, 0.3];
    const along = (side: 'left' | 'right') => resolveMeasurement('wristAlongShoulders')({ world, image: [], side, params: {} });
    expect(along('right')).toBeCloseTo(1, 5);
    expect(along('left')).toBeCloseTo(-1, 5);
  });

  it('wristHeightAboveHipsWorld is world-space height above the hip centre, in 3D torso lengths, per racket side', () => {
    // World y points down. Torso: hips at y=0, shoulders at y=-0.5 and 0.1
    // forward in z -> length hypot(0.5, 0.1).
    const world = Array.from({ length: 33 }, () => [0, 0, 0] as [number, number, number]);
    world[L.LEFT_SHOULDER] = [-0.2, -0.5, 0.1];
    world[L.RIGHT_SHOULDER] = [0.2, -0.5, 0.1];
    world[L.RIGHT_WRIST] = [0.3, -0.7, 0];
    world[L.LEFT_WRIST] = [-0.3, 0.2, 0];
    const torso = Math.hypot(0.5, 0.1);
    const read = (side: 'left' | 'right') => resolveMeasurement('wristHeightAboveHipsWorld')({ world, image: [], side, params: {} });
    expect(read('right')).toBeCloseTo(0.7 / torso, 6);
    expect(read('left')).toBeCloseTo(-0.2 / torso, 6);
  });

  it('wristForwardOfShoulders and shoulderYawWorld let a wrist be re-read against another frame\'s shoulder line', () => {
    // Shoulders along +x (right-handed: other shoulder -> racket shoulder),
    // yaw 0. A wrist half a shoulder width ahead (+z) reads forward 0.5.
    const world = Array.from({ length: 33 }, () => [0, 0, 0] as [number, number, number]);
    world[L.LEFT_SHOULDER] = [-0.2, -0.5, 0];
    world[L.RIGHT_SHOULDER] = [0.2, -0.5, 0];
    world[L.RIGHT_WRIST] = [0, 0, 0.2];
    const read = (fn: string) => resolveMeasurement(fn)({ world, image: [], side: 'right', params: {} });
    expect(read('shoulderYawWorld')).toBeCloseTo(0, 5);
    expect(read('wristForwardOfShoulders')).toBeCloseTo(0.5, 5);
    expect(read('wristAlongShoulders')).toBeCloseTo(0, 5);

    // The trunk turns 90 degrees and the wrist turns with it: along its OWN
    // shoulder line it has not moved (still 0 along, 0.5 forward), but held
    // against the first frame's line it has travelled half a shoulder width
    // toward the racket shoulder - the trunk-turn travel stroke.ts counts.
    world[L.LEFT_SHOULDER] = [0, -0.5, 0.2];
    world[L.RIGHT_SHOULDER] = [0, -0.5, -0.2];
    world[L.RIGHT_WRIST] = [0.2, 0, 0];
    const yaw = read('shoulderYawWorld');
    expect(yaw).toBeCloseTo(-Math.PI / 2, 5);
    expect(read('wristAlongShoulders')).toBeCloseTo(0, 5);
    expect(read('wristForwardOfShoulders')).toBeCloseTo(0.5, 5);
    const turn = yaw - 0;
    const alongFirstLine = read('wristAlongShoulders') * Math.cos(turn) - read('wristForwardOfShoulders') * Math.sin(turn);
    expect(alongFirstLine).toBeCloseTo(0.5, 5);

    // Left-handed: the axis runs right shoulder -> left shoulder instead.
    world[L.LEFT_SHOULDER] = [-0.2, -0.5, 0];
    world[L.RIGHT_SHOULDER] = [0.2, -0.5, 0];
    world[L.LEFT_WRIST] = [0, 0, 0.2];
    const left = (fn: string) => resolveMeasurement(fn)({ world, image: [], side: 'left', params: {} });
    expect(Math.abs(left('shoulderYawWorld'))).toBeCloseTo(Math.PI, 5);
    expect(left('wristForwardOfShoulders')).toBeCloseTo(-0.5, 5);
  });

  it('bodyJumpImage reads a cut as a jump but a left/right label swap as no motion', () => {
    const before = body();
    const measure = (image: ReturnType<typeof body>, prevImage: ReturnType<typeof body> | null) =>
      resolveMeasurement('bodyJumpImage')({ world: [], image, prevImage, side: 'right', params: {}, prevWorld: null, dtSeconds: 0 });
    expect(measure(before, null)).toBe(0);
    const shifted = body().map(([x, y, z, v]) => [x + 0.1, y, z, v] as [number, number, number, number]);
    expect(measure(shifted, before)).toBeCloseTo(0.5, 5);
    const swapped = before.map((_, j) => before[j === 0 ? 0 : j % 2 === 1 ? j + 1 : j - 1] ?? before[j]!);
    expect(measure(swapped, before)).toBeCloseTo(0, 5);
  });
});
