import { describe, expect, it } from 'vitest';
import { classifyCameraView, computeCameraOrientation, orientationToYawDegrees } from '../src/cameraAngle';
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

describe('classifyCameraView', () => {
  it('classifies a yaw near 0 as coronal', () => {
    expect(classifyCameraView(2)).toBe('coronal');
  });

  it('classifies a yaw near 90 as sagittal', () => {
    expect(classifyCameraView(88)).toBe('sagittal');
  });

  it('classifies a yaw near -90 as sagittal (abs before fold)', () => {
    expect(classifyCameraView(-88)).toBe('sagittal');
  });

  it('folds a yaw near +/-180 back to coronal, not sagittal', () => {
    // 175 is 5 degrees off from 180 (coronal), not 5 degrees off from 90
    // (sagittal). A classifier that reads Math.abs(yaw) < 45 without first
    // folding into [0, 90] would wrongly call this sagittal.
    expect(classifyCameraView(175)).toBe('coronal');
    expect(classifyCameraView(-175)).toBe('coronal');
  });

  it('splits exactly at 45 degrees, sagittal-inclusive', () => {
    expect(classifyCameraView(44)).toBe('coronal');
    expect(classifyCameraView(45)).toBe('sagittal');
  });

  it('splits at the folded 45-degree boundary near 180 too (135 degrees)', () => {
    // |135| folds to 180 - 135 = 45 (sagittal, matching the direct 45-degree
    // case above), while |136| folds to 44 (coronal) - proves folding, not a
    // second hardcoded threshold near 180.
    expect(classifyCameraView(135)).toBe('sagittal');
    expect(classifyCameraView(136)).toBe('coronal');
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
