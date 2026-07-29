import { describe, expect, it } from 'vitest';
import { aggregateToleranceBand, buildToleranceProfile, diffMetric, alignAndDiff } from '../src/diff';
import { makeContractMetrics, makeToleranceBand } from './fixtures';

describe('aggregateToleranceBand', () => {
  it('computes mean and [min,max] range across multiple clips', () => {
    const band = aggregateToleranceBand('setup', [90, 100, 110]);
    expect(band.mean).toBeCloseTo(100, 5);
    expect(band.range).toEqual([90, 110]);
    expect(band.nClips).toBe(3);
  });

  it('degrades to a zero-width band with a single clip - by design, not a bug', () => {
    const band = aggregateToleranceBand('setup', [97]);
    expect(band.mean).toBe(97);
    expect(band.range).toEqual([97, 97]);
    expect(band.nClips).toBe(1);
  });

  it('throws rather than silently producing NaN on empty input', () => {
    expect(() => aggregateToleranceBand('setup', [])).toThrow();
  });
});

describe('buildToleranceProfile', () => {
  it('aggregates every contract metric across all supplied clips', () => {
    const clips = [
      makeContractMetrics({ elbowAngle: 90, kneeBend: 140 }),
      makeContractMetrics({ elbowAngle: 110, kneeBend: 160 }),
    ];
    const profile = buildToleranceProfile(clips);
    expect(profile.elbowAngle.mean).toBeCloseTo(100, 5);
    expect(profile.elbowAngle.range).toEqual([90, 110]);
    expect(profile.kneeBend.range).toEqual([140, 160]);
    expect(profile.elbowAngle.phase).toBe('setup');
    expect(profile.kneeBend.phase).toBe('dip');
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
    ]);
    const diffs = alignAndDiff(userMetrics, profile);
    expect(diffs.elbowAngle.inBand).toBe(false); // 130 is well outside [95,100]
    expect(diffs.kneeBend.inBand).toBe(true); // 150 matches exactly
  });
});
