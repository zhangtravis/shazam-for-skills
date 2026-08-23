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
