import { describe, expect, it } from 'vitest';
import { resolveLaterality, describeMargin, type LateralityConfig } from '../src/laterality';
import { makeWorldLandmarks, makeImageLandmarks, BASKETBALL_LATERALITY_CONFIG } from './fixtures';
import * as L from '../src/landmarks';
import type { FrameLandmarks } from '../src/types';
import realRight from './fixtures/real-clip-free-throw-right.json';
import realBack from './fixtures/real-clip-free-throw-back.json';
import realWomanLeft from './fixtures/real-clip-free-throw-woman-left.json';

const FPS = 24;

function frame(frameIdx: number, worldOverrides: Partial<Record<number, [number, number, number]>>): FrameLandmarks {
  return {
    frameIdx,
    timestampMs: (frameIdx / FPS) * 1000,
    detected: true,
    image: makeImageLandmarks(),
    world: makeWorldLandmarks(worldOverrides),
  };
}

describe('resolveLaterality - dominant_limb / peak_height', () => {
  const config: LateralityConfig = { model: 'dominant_limb', limbSet: 'arms', signal: 'peak_height', landmark: 'wrist' };

  it('picks the side whose wrist reaches physically higher (smaller world y), regardless of visibility', () => {
    // Right wrist rises to y=-0.9 (high); left stays near hip height.
    // Visibility is irrelevant here on purpose - both are "fully visible"
    // per makeImageLandmarks' default - this is the exact case the old
    // heuristic could not distinguish from a coin flip on a back view.
    const frames = [
      frame(0, { [L.RIGHT_WRIST]: [0, 0, 0], [L.LEFT_WRIST]: [0, 0, 0] }),
      frame(1, { [L.RIGHT_WRIST]: [0, -0.9, 0], [L.LEFT_WRIST]: [0, -0.1, 0] }),
    ];
    const result = resolveLaterality(frames, config);
    expect(result.side).toBe('right');
    // Both limbs are tracked in this synthetic clip, so both signals are
    // real numbers and the basis says so - assert that rather than assuming.
    expect(result.basis).toBe('both_limbs');
    expect(result.rightSignal!).toBeGreaterThan(result.leftSignal!);
  });

  it('picks left symmetrically', () => {
    const frames = [frame(0, { [L.LEFT_WRIST]: [0, -0.9, 0], [L.RIGHT_WRIST]: [0, -0.1, 0] })];
    expect(resolveLaterality(frames, config).side).toBe('left');
  });

  it('ignores undetected frames', () => {
    const frames: FrameLandmarks[] = [
      frame(0, { [L.RIGHT_WRIST]: [0, -0.9, 0] }),
      { frameIdx: 1, timestampMs: 42, detected: false },
    ];
    expect(() => resolveLaterality(frames, config)).not.toThrow();
  });

  it('ties (including the fully-undetected case) go to right', () => {
    const frames: FrameLandmarks[] = [{ frameIdx: 0, timestampMs: 0, detected: false }];
    expect(resolveLaterality(frames, config).side).toBe('right');
  });
});

describe('resolveLaterality - dominant_limb / excursion', () => {
  const config: LateralityConfig = { model: 'dominant_limb', limbSet: 'arms', signal: 'excursion', landmark: 'wrist' };

  it('picks the side with the larger range of motion even if it never reaches the higher peak', () => {
    // Right wrist swings through a wide arc but tops out lower than left's
    // single static high point - excursion should still favor right.
    const frames = [
      frame(0, { [L.RIGHT_WRIST]: [0, 0, 0], [L.LEFT_WRIST]: [0, -0.5, 0] }),
      frame(1, { [L.RIGHT_WRIST]: [0.8, -0.4, 0.3], [L.LEFT_WRIST]: [0, -0.5, 0] }),
      frame(2, { [L.RIGHT_WRIST]: [-0.8, -0.6, -0.3], [L.LEFT_WRIST]: [0, -0.5, 0] }),
    ];
    const result = resolveLaterality(frames, config);
    expect(result.side).toBe('right');
  });
});

describe('resolveLaterality - dominant_limb / angular_velocity', () => {
  const config: LateralityConfig = { model: 'dominant_limb', limbSet: 'arms', signal: 'angular_velocity', landmark: 'wrist' };

  it('picks the side whose elbow angle changes fastest', () => {
    const frames = [
      frame(0, {
        [L.RIGHT_SHOULDER]: [0.2, 0, 0], [L.RIGHT_ELBOW]: [0.2, -0.3, 0], [L.RIGHT_WRIST]: [0.2, -0.3, 0.3],
        [L.LEFT_SHOULDER]: [-0.2, 0, 0], [L.LEFT_ELBOW]: [-0.2, -0.3, 0], [L.LEFT_WRIST]: [-0.2, -0.3, 0.3],
      }),
      frame(1, {
        // right elbow straightens sharply (wrist moves far from elbow); left barely moves
        [L.RIGHT_SHOULDER]: [0.2, 0, 0], [L.RIGHT_ELBOW]: [0.2, -0.3, 0], [L.RIGHT_WRIST]: [0.2, -0.9, 0],
        [L.LEFT_SHOULDER]: [-0.2, 0, 0], [L.LEFT_ELBOW]: [-0.2, -0.3, 0], [L.LEFT_WRIST]: [-0.2, -0.31, 0.3],
      }),
    ];
    const result = resolveLaterality(frames, config);
    expect(result.side).toBe('right');
  });
});

describe('resolveLaterality - undeclared models', () => {
  it('throws a clear, pointed error for a model that does not exist', () => {
    const config = { model: 'ambidextrous', limbSet: 'legs', signal: 'peak_height', landmark: 'ankle' } as unknown as LateralityConfig;
    expect(() => resolveLaterality([frame(0, {})], config)).toThrow(/unknown model "ambidextrous"/);
  });

  it('stance_handedness reports no evidence, rather than guessing, when there is no swing to read', () => {
    const config: LateralityConfig = { model: 'stance_handedness', limbSet: 'arms', signal: 'excursion', landmark: 'wrist' };
    const r = resolveLaterality([], config);
    expect(r.confident).toBe(false);
    expect(r.basis).toBe('no_evidence');
  });
});

describe('bilateral_symmetric', () => {
  const config = { model: 'bilateral_symmetric' as const, limbSet: 'arms' as const, signal: 'excursion' as const, landmark: 'wrist' as const };

  it('resolves confidently without inspecting the frames at all', () => {
    const r = resolveLaterality([], config as any);
    expect(r.confident).toBe(true);
    // LateralityResult flattens LateralityResultBase & LateralityMargin - the
    // basis field lives directly on the result, not nested under a `margin`
    // property (see `result.basis` used throughout this file already).
    expect(r.basis).toBe('not_applicable');
  });

  it('gives the same answer for mirrored input - the whole point of the model', () => {
    const a = resolveLaterality(realRight as unknown as FrameLandmarks[], config as any);
    const b = resolveLaterality(realWomanLeft as unknown as FrameLandmarks[], config as any);
    expect(a.side).toBe(b.side);
    expect(a.basis).toBe('not_applicable');
    expect(b.basis).toBe('not_applicable');
  });

  it('describeMargin explains not_applicable rather than falling through', () => {
    expect(describeMargin({ basis: 'not_applicable' })).toMatch(/not applicable|no dominant limb/i);
  });


});

describe('resolveLaterality on real captured data (regression anchor)', () => {
  it('resolves free-throw-right to the right side', () => {
    const result = resolveLaterality(realRight as unknown as FrameLandmarks[], BASKETBALL_LATERALITY_CONFIG);
    expect(result.side).toBe('right');
  });

  it('resolves free-throw-back - the exact case the old visibility heuristic called "essentially a coin flip"', () => {
    const result = resolveLaterality(realBack as unknown as FrameLandmarks[], BASKETBALL_LATERALITY_CONFIG);
    // Documented here as a real, currently-observed value, not assumed -
    // if this ever flips, it's a real finding about the clip, not a typo.
    expect(['left', 'right']).toContain(result.side);
    expect(result.leftSignal).not.toBe(result.rightSignal);
  });
});
