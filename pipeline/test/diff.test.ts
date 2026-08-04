import { describe, expect, it } from 'vitest';
import { aggregateToleranceBand, buildToleranceProfile, diffMetric, alignAndDiff } from '../src/diff';
import { makeContractMetrics, makeToleranceBand, TEST_TOLERANCES } from './fixtures';

const ELBOW = TEST_TOLERANCES.elbowAngle;          // tolerance 10, ceiling 25
const HOLD = TEST_TOLERANCES.followThroughHold;    // tolerance 0.15, ceiling 0.35, min 0

describe('aggregateToleranceBand', () => {
  it('uses K * sample SD as the half-width when it sits between the floor and the ceiling', () => {
    // [90,100,110] -> mean 100, sample SD 10, K=1 -> half-width 10.
    const band = aggregateToleranceBand('setup', [90, 100, 110], ELBOW);
    expect(band.mean).toBeCloseTo(100, 5);
    expect(band.range[0]).toBeCloseTo(90, 5);
    expect(band.range[1]).toBeCloseTo(110, 5);
    expect(band.nClips).toBe(3);
    expect(band.confidence).toBe('ok');
  });

  it('floors a single-clip band at `tolerance` instead of collapsing to zero width', () => {
    const band = aggregateToleranceBand('setup', [97], ELBOW);
    expect(band.range[0]).toBeCloseTo(87, 5);
    expect(band.range[1]).toBeCloseTo(107, 5);
  });

  it('never emits NaN at n=1, where the n-1 denominator would be 0/0', () => {
    const band = aggregateToleranceBand('setup', [97], ELBOW);
    expect(Number.isFinite(band.range[0])).toBe(true);
    expect(Number.isFinite(band.range[1])).toBe(true);
    expect(Number.isFinite(band.mean)).toBe(true);
  });

  it('marks a single-clip band low confidence - zero spread is no information, not agreement', () => {
    expect(aggregateToleranceBand('setup', [97], ELBOW).confidence).toBe('low');
  });

  it('marks a two-clip band low confidence even when the two clips agree exactly', () => {
    expect(aggregateToleranceBand('setup', [100, 100], ELBOW).confidence).toBe('low');
  });

  it('caps the half-width at `ceiling` and marks it low when clips disagree past it', () => {
    // [50,100,150] -> mean 100, sample SD 50 -> would be 50, capped to 25.
    const band = aggregateToleranceBand('setup', [50, 100, 150], ELBOW);
    expect(band.range[0]).toBeCloseTo(75, 5);
    expect(band.range[1]).toBeCloseTo(125, 5);
    expect(band.nClips).toBe(3);
    expect(band.confidence).toBe('low');
  });

  it('clamps the range to physical bounds, producing an asymmetric band at a boundary', () => {
    // mean 0.05 +/- 0.15 = [-0.10, 0.20]; a negative hold duration is meaningless.
    const band = aggregateToleranceBand('followThrough', [0.05, 0.05, 0.05], HOLD);
    expect(band.range[0]).toBe(0);
    expect(band.range[1]).toBeCloseTo(0.2, 5);
  });

  it('throws rather than silently producing NaN on empty input', () => {
    expect(() => aggregateToleranceBand('setup', [], ELBOW)).toThrow();
  });

  it('throws on an inverted config, which would make clamp return the wrong bound', () => {
    expect(() => aggregateToleranceBand('setup', [100], { tolerance: 30, ceiling: 25 }))
      .toThrow(/tolerance/);
  });
});

describe('buildToleranceProfile', () => {
  it('aggregates every contract metric across all supplied clips', () => {
    const clips = [
      makeContractMetrics({ elbowAngle: 90, kneeBend: 140 }),
      makeContractMetrics({ elbowAngle: 110, kneeBend: 160 }),
    ];
    const profile = buildToleranceProfile(clips, TEST_TOLERANCES);
    expect(profile.elbowAngle.mean).toBeCloseTo(100, 5);
    // sample SD of [90,110] is 14.14, inside [10, 25], so it drives the width.
    expect(profile.elbowAngle.range[0]).toBeCloseTo(85.86, 2);
    expect(profile.elbowAngle.range[1]).toBeCloseTo(114.14, 2);
    expect(profile.elbowAngle.phase).toBe('setup');
    expect(profile.kneeBend.phase).toBe('dip');
    // Two clips is below the confidence floor regardless of agreement.
    expect(profile.elbowAngle.confidence).toBe('low');
  });
});

describe('diffMetric', () => {
  it('flags in-band correctly at the exact boundary (inclusive)', () => {
    const band = makeToleranceBand('setup', 100, [90, 110]);
    expect(diffMetric(90, band).inBand).toBe(true);
    expect(diffMetric(110, band).inBand).toBe(true);
    expect(diffMetric(89.99, band).inBand).toBe(false);
    expect(diffMetric(110.01, band).inBand).toBe(false);
  });

  it('reports delta as user value minus reference mean, signed', () => {
    const band = makeToleranceBand('release', 60, [50, 70]);
    expect(diffMetric(75, band).deltaFromMean).toBeCloseTo(15, 5);
    expect(diffMetric(45, band).deltaFromMean).toBeCloseTo(-15, 5);
  });
});

describe('alignAndDiff', () => {
  it('diffs every metric by matching phase label (the required baseline alignment)', () => {
    const userMetrics = makeContractMetrics({ elbowAngle: 130, kneeBend: 150 });
    const profile = buildToleranceProfile([
      makeContractMetrics({ elbowAngle: 95, kneeBend: 150 }),
      makeContractMetrics({ elbowAngle: 100, kneeBend: 150 }),
    ], TEST_TOLERANCES);
    const diffs = alignAndDiff(userMetrics, profile);
    expect(diffs.elbowAngle.inBand).toBe(false); // 130 is well outside [95,100]
    expect(diffs.kneeBend.inBand).toBe(true); // 150 matches exactly
  });
});
