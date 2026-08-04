import { describe, expect, it } from 'vitest';
import { analyzeAttempt } from '../src/analyzeAttempt';
import { analyzeReferenceClip } from '../src/analyzeReferenceClip';
import { buildToleranceProfile } from '../src/diff';
import { BASKETBALL_LATERALITY_CONFIG, TEST_TOLERANCES } from './fixtures';
import type { FrameLandmarks } from '../src/types';
import realRight from './fixtures/real-clip-free-throw-right.json';
import realBack from './fixtures/real-clip-free-throw-back.json';
import realRight2 from './fixtures/real-clip-free-throw-right2.json';
import realWomanRight from './fixtures/real-clip-free-throw-woman-right.json';

const rightFrames = realRight as unknown as FrameLandmarks[];
const backFrames = realBack as unknown as FrameLandmarks[];
const right2Frames = realRight2 as unknown as FrameLandmarks[];
const womanRightFrames = realWomanRight as unknown as FrameLandmarks[];

function referenceMetrics(frames: FrameLandmarks[]) {
  return analyzeReferenceClip(frames, BASKETBALL_LATERALITY_CONFIG).metrics;
}

describe('analyzeAttempt - regression anchors on real captured data', () => {
  it('diffing a clip against a single-clip profile built from itself produces an exact, zero-delta in-band match for every metric', () => {
    // A single-clip reference band is centred on the clip's own value with
    // the declared tolerance as its half-width - self-comparison against it
    // is a precise, deterministic anchor: since analyzeAttempt and
    // analyzeReferenceClip share the same extraction/metric code, the
    // user value must exactly equal the band mean.
    const profile = buildToleranceProfile([referenceMetrics(rightFrames)], TEST_TOLERANCES);
    const result = analyzeAttempt(rightFrames, profile, BASKETBALL_LATERALITY_CONFIG);
    expect(result.valid).toBe(true);
    if (!result.valid) return;
    for (const [name, d] of Object.entries(result.diffs)) {
      expect(d.deltaFromMean, name).toBeCloseTo(0, 9);
      expect(d.inBand, name).toBe(true);
    }
  });

  it('a contributing clip falls in-band except where the ceiling capped that metric', () => {
    // Was "always in-band, by construction" - true only while the band was a
    // raw [min,max] range. A capped half-width means a contributing outlier
    // can now sit outside the band it helped build, which is what the cap is
    // FOR. elbowFlare is exactly that case: right=59.3 vs back=9.6 (a
    // cross-view pool - see #40) leaves the clip 24.9 from the mean against a
    // ceiling of 12.
    const profile = buildToleranceProfile(
      [referenceMetrics(rightFrames), referenceMetrics(backFrames)],
      TEST_TOLERANCES,
    );
    const result = analyzeAttempt(rightFrames, profile, BASKETBALL_LATERALITY_CONFIG);
    expect(result.valid).toBe(true);
    if (!result.valid) return;
    for (const [name, d] of Object.entries(result.diffs)) {
      expect(d.inBand, name).toBe(name !== 'elbowFlare');
    }
  });

  it('rejects a genuinely low-quality clip (free-throw-right2, 70/144 frames detected) via the validity gate rather than producing confident nonsense', () => {
    // This is a real, previously-verified-live behavior, not a synthetic
    // case - free-throw-right2's detection rate (~49%) sits just under
    // checkAttemptValidity's 50% threshold. If pose extraction, the
    // validity gate, or its threshold ever regress, this must fail loudly
    // here rather than silently starting to "diff" garbage.
    const profile = buildToleranceProfile([referenceMetrics(rightFrames)], TEST_TOLERANCES);
    const result = analyzeAttempt(right2Frames, profile, BASKETBALL_LATERALITY_CONFIG);
    expect(result.valid).toBe(false);
    if (result.valid) return;
    expect(result.validity.failure).toBe('low_detection_rate');
  });

  it('rejects empty input without crashing', () => {
    const profile = buildToleranceProfile([referenceMetrics(rightFrames)], TEST_TOLERANCES);
    const result = analyzeAttempt([], profile, BASKETBALL_LATERALITY_CONFIG);
    expect(result.valid).toBe(false);
    if (result.valid) return;
    expect(result.validity.failure).toBe('no_frames');
  });

  it('reports a finite canonical yaw, computed the same way analyzeReferenceClip does', () => {
    const profile = buildToleranceProfile([referenceMetrics(rightFrames)], TEST_TOLERANCES);
    const result = analyzeAttempt(rightFrames, profile, BASKETBALL_LATERALITY_CONFIG);
    expect(result.valid).toBe(true);
    if (!result.valid) return;
    expect(result.canonicalYawDegrees).toBe(analyzeReferenceClip(rightFrames, BASKETBALL_LATERALITY_CONFIG).canonicalYawDegrees);
  });

  it('flags an out-of-band metric when the attempt differs from a tight single-clip band (free-throw-woman-right vs. a band built only from free-throw-right - a different shooter, a different camera angle)', () => {
    // Not free-throw-back here on purpose - see the abstention test below.
    // free-throw-woman-right has a decisive excursion margin (~1.1%), so
    // this exercises the diff/out-of-band mechanism without also exercising
    // the laterality-confidence gate.
    const profile = buildToleranceProfile([referenceMetrics(rightFrames)], TEST_TOLERANCES);
    const result = analyzeAttempt(womanRightFrames, profile, BASKETBALL_LATERALITY_CONFIG);
    expect(result.valid).toBe(true);
    if (!result.valid) return;
    const outOfBand = Object.values(result.diffs).filter((d) => !d.inBand);
    expect(outOfBand.length).toBeGreaterThan(0);
  });

  it('abstains on free-throw-back rather than confidently picking a side (~0.5% excursion margin - the real clip that motivated CONFIDENCE_MARGIN_RATIO, see docs/PIPELINE.md §4.2)', () => {
    // This is the honest limit of excursion-as-signal: on a well-formed
    // two-handed motion, both arms travel together until release, so their
    // bounding boxes are nearly identical by construction. Locking this in
    // as a regression anchor, not just a laterality.ts unit test, so a
    // future change to analyzeAttempt's gate ordering can't silently start
    // diffing this clip against a side it isn't actually confident about.
    const profile = buildToleranceProfile([referenceMetrics(rightFrames)], TEST_TOLERANCES);
    const result = analyzeAttempt(backFrames, profile, BASKETBALL_LATERALITY_CONFIG);
    expect(result.valid).toBe(false);
    if (result.valid) return;
    expect(result.validity.failure).toBe('ambiguous_laterality');
  });
});
