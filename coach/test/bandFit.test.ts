import { describe, expect, it } from 'vitest';
import type { MetricDiff } from 'pipeline';
import { bandFit, bandFitRatio, rankInBandByFit } from '../src/bandFit';

function diff(over: Partial<MetricDiff> = {}): MetricDiff {
  return { phase: 'release', userValue: 10, referenceMean: 10, referenceRange: [8, 12], deltaFromMean: 0, inBand: true, ...over };
}

describe('bandFitRatio', () => {
  it('is 0 on the reference mean', () => {
    expect(bandFitRatio(diff())).toBe(0);
  });

  it('measures toward the edge the athlete is on, not half the band width', () => {
    // Band [8, 20] around a mean of 10: the clamp made the upper half three
    // times the lower one. A delta of +3 is a quarter of the way to the high
    // edge, while the same delta downward would be out of band entirely.
    const asymmetric = { referenceMean: 10, referenceRange: [8, 20] as [number, number] };
    expect(bandFitRatio(diff({ ...asymmetric, deltaFromMean: 3, userValue: 13 }))).toBeCloseTo(0.3);
    expect(bandFitRatio(diff({ ...asymmetric, deltaFromMean: -1, userValue: 9 }))).toBeCloseTo(0.5);
  });

  it('is null on a zero-width band', () => {
    // lo === hi means one reference clip: there is no spread to sit inside,
    // so "how tightly this matched" has no answer. Same trap severity.ts guards.
    expect(bandFitRatio(diff({ referenceRange: [10, 10] }))).toBeNull();
  });

  it('is null when the metric is out of band', () => {
    expect(bandFitRatio(diff({ inBand: false, deltaFromMean: 9, userValue: 19 }))).toBeNull();
  });

  it('is null when the clamp collapsed the side the athlete is on', () => {
    // A band clamped at the mean on one side (e.g. tolerance.max === mean):
    // every positive delta is out of band, so a positive delta here is a
    // contradiction rather than a tight match.
    expect(bandFitRatio(diff({ referenceRange: [8, 10], deltaFromMean: 1, userValue: 11 }))).toBeNull();
  });
});

describe('bandFit', () => {
  it('is locked well inside the band', () => {
    expect(bandFit(diff({ deltaFromMean: 0.5, userValue: 10.5 }))).toBe('locked');
  });

  it('is comfortable between the two thresholds', () => {
    // ratio 0.5 of a half-width of 2.
    expect(bandFit(diff({ deltaFromMean: 1, userValue: 11 }))).toBe('comfortable');
  });

  it('is edge near the boundary', () => {
    // ratio 0.9.
    expect(bandFit(diff({ deltaFromMean: 1.8, userValue: 11.8 }))).toBe('edge');
  });

  it('treats the thresholds as upper-exclusive boundaries', () => {
    expect(bandFit(diff({ deltaFromMean: 0.7, userValue: 10.7 }))).toBe('comfortable'); // ratio 0.35
    expect(bandFit(diff({ deltaFromMean: 1.5, userValue: 11.5 }))).toBe('edge'); // ratio 0.75
  });

  it('is unknown wherever the ratio has no answer', () => {
    expect(bandFit(diff({ referenceRange: [10, 10] }))).toBe('unknown');
    expect(bandFit(diff({ inBand: false, deltaFromMean: 9, userValue: 19 }))).toBe('unknown');
  });

  it('reads a negative delta the same as its mirror', () => {
    expect(bandFit(diff({ deltaFromMean: -1.8, userValue: 8.2 }))).toBe('edge');
  });
});

describe('rankInBandByFit', () => {
  it('orders in-band metrics tightest first', () => {
    const ranked = rankInBandByFit([
      { name: 'loose', diff: diff({ deltaFromMean: 1.8, userValue: 11.8 }) },
      { name: 'tight', diff: diff({ deltaFromMean: 0.2, userValue: 10.2 }) },
      { name: 'middle', diff: diff({ deltaFromMean: 1, userValue: 11 }) },
    ]);
    expect(ranked.map((r) => r.name)).toEqual(['tight', 'middle', 'loose']);
    expect(ranked[0]!.fit).toBe('locked');
    expect(ranked[2]!.fit).toBe('edge');
  });

  it('drops metrics with no usable ratio rather than ranking them', () => {
    const ranked = rankInBandByFit([
      { name: 'flawed', diff: diff({ inBand: false, deltaFromMean: 9, userValue: 19 }) },
      { name: 'degenerate', diff: diff({ referenceRange: [10, 10] }) },
      { name: 'real', diff: diff({ deltaFromMean: 1, userValue: 11 }) },
    ]);
    expect(ranked.map((r) => r.name)).toEqual(['real']);
  });

  it('is empty when nothing is rankable', () => {
    expect(rankInBandByFit([{ name: 'flawed', diff: diff({ inBand: false, deltaFromMean: 9, userValue: 19 }) }])).toEqual([]);
  });
});
