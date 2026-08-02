import { describe, expect, it } from 'vitest';
import { mirrorFrame, mirrorFrames } from '../src/mirror';
import { makeWorldLandmarks, makeImageLandmarks } from './fixtures';
import * as L from '../src/landmarks';
import type { FrameLandmarks, Landmark, WorldLandmark } from '../src/types';

function expectVecClose(actual: readonly number[], expected: readonly number[]): void {
  expect(actual).toHaveLength(expected.length);
  actual.forEach((v, i) => expect(v).toBeCloseTo(expected[i]));
}

function frame(overrides: {
  world?: Partial<Record<number, WorldLandmark>>;
  image?: Partial<Record<number, Landmark>>;
}): FrameLandmarks {
  return {
    frameIdx: 0,
    timestampMs: 0,
    detected: true,
    world: makeWorldLandmarks(overrides.world ?? {}),
    image: makeImageLandmarks(overrides.image ?? {}),
  };
}

describe('mirrorFrame', () => {
  it('moves the left wrist world position into the right wrist slot, x negated', () => {
    const f = frame({ world: { [L.LEFT_WRIST]: [0.3, -0.5, 0.1] } });
    const mirrored = mirrorFrame(f);
    expectVecClose(mirrored.world![L.RIGHT_WRIST], [-0.3, -0.5, 0.1]);
    // the source slot reflects whatever was on the other side - here,
    // makeWorldLandmarks' default [0,0,0], negated is still (numerically) [0,0,0].
    expectVecClose(mirrored.world![L.LEFT_WRIST], [0, 0, 0]);
  });

  it('moves the right elbow image landmark into the left elbow slot, x reflected as 1-x, visibility untouched', () => {
    const f = frame({ image: { [L.RIGHT_ELBOW]: [0.8, 0.4, 0.05, 0.97] } });
    const mirrored = mirrorFrame(f);
    expectVecClose(mirrored.image![L.LEFT_ELBOW], [0.2, 0.4, 0.05, 0.97]);
  });

  it('leaves y and z untouched on every swapped pair - only the lateral (x) axis reflects', () => {
    const f = frame({ world: { [L.LEFT_SHOULDER]: [0.15, -0.9, 0.33], [L.RIGHT_SHOULDER]: [-0.15, -0.9, 0.31] } });
    const mirrored = mirrorFrame(f);
    expect(mirrored.world![L.RIGHT_SHOULDER]).toEqual([-0.15, -0.9, 0.33]);
    expect(mirrored.world![L.LEFT_SHOULDER]).toEqual([0.15, -0.9, 0.31]);
  });

  it('is its own inverse - mirroring twice returns the original frame', () => {
    const f = frame({
      world: { [L.LEFT_WRIST]: [0.3, -0.5, 0.1], [L.RIGHT_KNEE]: [-0.2, 0.4, -0.15] },
      image: { [L.LEFT_ANKLE]: [0.7, 0.9, 0.02, 0.88] },
    });
    expect(mirrorFrame(mirrorFrame(f))).toEqual(f);
  });

  it('preserves detected/frameIdx/timestampMs and leaves an undetected frame with no landmarks untouched', () => {
    const f: FrameLandmarks = { frameIdx: 7, timestampMs: 291.7, detected: false };
    expect(mirrorFrame(f)).toEqual(f);
  });
});

describe('mirrorFrames', () => {
  it('maps mirrorFrame over every frame in a clip, preserving order and length', () => {
    const clip = [frame({ world: { [L.LEFT_WRIST]: [0.3, -0.5, 0.1] } }), frame({ world: { [L.RIGHT_WRIST]: [0.4, -0.6, 0.2] } })];
    const mirrored = mirrorFrames(clip);
    expect(mirrored).toHaveLength(2);
    expect(mirrored[0].world![L.RIGHT_WRIST]).toEqual([-0.3, -0.5, 0.1]);
    expect(mirrored[1].world![L.LEFT_WRIST]).toEqual([-0.4, -0.6, 0.2]);
  });
});
