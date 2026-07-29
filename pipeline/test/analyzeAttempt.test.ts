import { describe, expect, it } from 'vitest';
import { analyzeAttempt } from '../src/analyzeAttempt';
import { analyzeReferenceClip } from '../src/analyzeReferenceClip';
import { buildToleranceProfile } from '../src/diff';
import { computeCameraOrientation, orientationToYawDegrees } from '../src/cameraAngle';
import type { FrameLandmarks } from '../src/types';
import realRight from './fixtures/real-clip-free-throw-right.json';
import realBack from './fixtures/real-clip-free-throw-back.json';
import realRight2 from './fixtures/real-clip-free-throw-right2.json';

const rightFrames = realRight as unknown as FrameLandmarks[];
const backFrames = realBack as unknown as FrameLandmarks[];
const right2Frames = realRight2 as unknown as FrameLandmarks[];

describe('analyzeAttempt - regression anchors on real captured data', () => {
  it('diffing a clip against a single-clip profile built from itself produces an exact, zero-delta in-band match for every metric', () => {
    // A single-clip reference band is a documented degenerate case
    // (zero-width range = the clip's own value) - self-comparison against
    // it is a precise, deterministic anchor: since analyzeAttempt and
    // analyzeReferenceClip share the same extraction/metric code, the
    // user value must exactly equal the band mean.
    const profile = buildToleranceProfile([analyzeReferenceClip(rightFrames).metrics]);
    const result = analyzeAttempt(rightFrames, profile);
    expect(result.valid).toBe(true);
    if (!result.valid) return;
    for (const [name, d] of Object.entries(result.diffs)) {
      expect(d.deltaFromMean, name).toBeCloseTo(0, 9);
      expect(d.inBand, name).toBe(true);
    }
  });

  it('a clip that contributed to a multi-clip band always falls in-band against that band, by construction', () => {
    const profile = buildToleranceProfile([analyzeReferenceClip(rightFrames).metrics, analyzeReferenceClip(backFrames).metrics]);
    const result = analyzeAttempt(rightFrames, profile);
    expect(result.valid).toBe(true);
    if (!result.valid) return;
    for (const [name, d] of Object.entries(result.diffs)) {
      expect(d.inBand, name).toBe(true);
    }
  });

  it('rejects a genuinely low-quality clip (free-throw-right2, 70/144 frames detected) via the validity gate rather than producing confident nonsense', () => {
    // This is a real, previously-verified-live behavior, not a synthetic
    // case - free-throw-right2's detection rate (~49%) sits just under
    // checkAttemptValidity's 50% threshold. If pose extraction, the
    // validity gate, or its threshold ever regress, this must fail loudly
    // here rather than silently starting to "diff" garbage.
    const profile = buildToleranceProfile([analyzeReferenceClip(rightFrames).metrics]);
    const result = analyzeAttempt(right2Frames, profile);
    expect(result.valid).toBe(false);
    if (result.valid) return;
    expect(result.validity.failure).toBe('low_detection_rate');
  });

  it('rejects empty input without crashing', () => {
    const profile = buildToleranceProfile([analyzeReferenceClip(rightFrames).metrics]);
    const result = analyzeAttempt([], profile);
    expect(result.valid).toBe(false);
    if (result.valid) return;
    expect(result.validity.failure).toBe('no_frames');
  });

  it('reports camera orientation/yaw metadata consistent with calling cameraAngle.ts directly - never used to gate which profile is diffed against', () => {
    const profile = buildToleranceProfile([analyzeReferenceClip(rightFrames).metrics]);
    const result = analyzeAttempt(rightFrames, profile);
    expect(result.valid).toBe(true);
    if (!result.valid) return;
    expect(result.cameraOrientation).toEqual(computeCameraOrientation(rightFrames));
    expect(result.canonicalYawDegrees).toBe(orientationToYawDegrees(result.cameraOrientation));
  });

  it('flags an out-of-band metric correctly when the attempt genuinely differs from a tight single-clip band', () => {
    const profile = buildToleranceProfile([analyzeReferenceClip(rightFrames).metrics]);
    const result = analyzeAttempt(backFrames, profile);
    expect(result.valid).toBe(true);
    if (!result.valid) return;
    // free-throw-back and free-throw-right are different camera angles of
    // different shooters' form - at least one metric should read as
    // measurably different against a zero-width band built from only one
    // of them.
    const outOfBand = Object.values(result.diffs).filter((d) => !d.inBand);
    expect(outOfBand.length).toBeGreaterThan(0);
  });
});
