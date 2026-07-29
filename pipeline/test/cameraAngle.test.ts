import { describe, expect, it } from 'vitest';
import { computeCameraOrientation, orientationToYawDegrees } from '../src/cameraAngle';
import { makeWorldLandmarks } from './fixtures';
import * as L from '../src/landmarks';
import type { FrameLandmarks } from '../src/types';
import realBack from './fixtures/real-clip-free-throw-back.json';
import realRight from './fixtures/real-clip-free-throw-right.json';

function frameWithShoulders(leftX: number, leftZ: number, rightX: number, rightZ: number): FrameLandmarks {
  return {
    frameIdx: 0,
    timestampMs: 0,
    detected: true,
    world: makeWorldLandmarks({ [L.LEFT_SHOULDER]: [leftX, 0, leftZ], [L.RIGHT_SHOULDER]: [rightX, 0, rightZ] }),
  };
}

describe('computeCameraOrientation - synthetic geometry', () => {
  it('reports a purely-x vector for a camera facing the frontal/coronal plane (e.g. a back or front view)', () => {
    // shoulders spread along x, no depth separation - camera views the body face-on/back-on
    const frames = [frameWithShoulders(-0.2, 0, 0.2, 0)];
    const [x, z] = computeCameraOrientation(frames);
    expect(Math.abs(x)).toBeCloseTo(1, 5);
    expect(Math.abs(z)).toBeCloseTo(0, 5);
  });

  it('reports a purely-z vector for a camera facing the sagittal plane (a side view)', () => {
    // shoulders at the same x but separated in depth - camera views from the side
    const frames = [frameWithShoulders(0, -0.2, 0, 0.2)];
    const [x, z] = computeCameraOrientation(frames);
    expect(Math.abs(x)).toBeCloseTo(0, 5);
    expect(Math.abs(z)).toBeCloseTo(1, 5);
  });

  it('averages across all detected frames and ignores undetected ones', () => {
    const frames: FrameLandmarks[] = [
      frameWithShoulders(-0.2, 0, 0.2, 0),
      { frameIdx: 1, timestampMs: 0, detected: false },
      frameWithShoulders(-0.2, 0, 0.2, 0),
    ];
    const [x, z] = computeCameraOrientation(frames);
    expect(Math.abs(x)).toBeCloseTo(1, 5);
    expect(Math.abs(z)).toBeCloseTo(0, 5);
  });

  it('throws rather than returning garbage when nothing was detected', () => {
    const frames: FrameLandmarks[] = [{ frameIdx: 0, timestampMs: 0, detected: false }];
    expect(() => computeCameraOrientation(frames)).toThrow(/no detected frames/);
  });
});

describe('orientationToYawDegrees', () => {
  it('is stable and reproducible for the same orientation vector', () => {
    const orientation = computeCameraOrientation([frameWithShoulders(-0.2, 0, 0.2, 0)]);
    expect(orientationToYawDegrees(orientation)).toBe(orientationToYawDegrees(orientation));
  });

  it('reports a right angle between a frontal/back view and a side view', () => {
    const frontal = orientationToYawDegrees(computeCameraOrientation([frameWithShoulders(-0.2, 0, 0.2, 0)]));
    const side = orientationToYawDegrees(computeCameraOrientation([frameWithShoulders(0, -0.2, 0, 0.2)]));
    expect(Math.abs(Math.abs(frontal - side) - 90)).toBeLessThan(1);
  });

  it('stays within (-180, 180] for real captured data', () => {
    const backYaw = orientationToYawDegrees(computeCameraOrientation(realBack as unknown as FrameLandmarks[]));
    const rightYaw = orientationToYawDegrees(computeCameraOrientation(realRight as unknown as FrameLandmarks[]));
    for (const yaw of [backYaw, rightYaw]) {
      expect(yaw).toBeGreaterThan(-180);
      expect(yaw).toBeLessThanOrEqual(180);
    }
  });
});

describe('camera orientation on real captured data (regression anchor)', () => {
  it('discriminates back-view from right-view as ~perpendicular, not by coincidence', () => {
    const backOrientation = computeCameraOrientation(realBack as unknown as FrameLandmarks[]);
    const rightOrientation = computeCameraOrientation(realRight as unknown as FrameLandmarks[]);
    const cosineSimilarity = backOrientation[0] * rightOrientation[0] + backOrientation[1] * rightOrientation[1];
    // real clips are noisier than synthetic ones - allow a wider tolerance,
    // but this must still land near 0, not near ±1, or the whole approach
    // doesn't discriminate real angle groups the way the theory predicts.
    expect(Math.abs(cosineSimilarity)).toBeLessThan(0.15);
  });
});
