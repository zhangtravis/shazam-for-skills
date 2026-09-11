import { describe, expect, it } from 'vitest';
import type { MetricDiff } from 'pipeline';
import { severityForPhase } from '../src/severity';

function diff(over: Partial<MetricDiff> = {}): MetricDiff {
  return { phase: 'impact', userValue: 10, referenceMean: 10, referenceRange: [8, 12], deltaFromMean: 0, inBand: true, ...over };
}

describe('severityForPhase', () => {
  it('is good when every metric is in band', () => {
    expect(severityForPhase([{ name: 'a', diff: diff() }, { name: 'b', diff: diff() }])).toBe('good');
  });

  it('is good for a phase with no metrics at all', () => {
    // golf's `finish` is detected but measures nothing (finishHold deferred).
    expect(severityForPhase([])).toBe('good');
  });

  it('is minor when a metric is out of band but within one band width of the mean', () => {
    // band width is 12 - 8 = 4; delta of 3 is outside the band but under it.
    expect(severityForPhase([{ name: 'a', diff: diff({ inBand: false, deltaFromMean: 3 }) }])).toBe('minor');
  });

  it('is major when the worst delta exceeds the full band width', () => {
    expect(severityForPhase([{ name: 'a', diff: diff({ inBand: false, deltaFromMean: 5 }) }])).toBe('major');
  });

  it('measures the delta by absolute value, so a negative delta can be major', () => {
    expect(severityForPhase([{ name: 'a', diff: diff({ inBand: false, deltaFromMean: -5 }) }])).toBe('major');
  });

  it('caps at minor when the reference range is degenerate', () => {
    // lo === hi means only one reference clip existed, so any deviation flags
    // and the band width is 0 - every out-of-band metric would read major.
    expect(severityForPhase([{ name: 'a', diff: diff({ inBand: false, deltaFromMean: 99, referenceRange: [10, 10] }) }])).toBe('minor');
  });

  it('takes the worst metric in the phase, not the first', () => {
    const diffs = [
      { name: 'a', diff: diff({ inBand: false, deltaFromMean: 1 }) },
      { name: 'b', diff: diff({ inBand: false, deltaFromMean: 9 }) },
    ];
    expect(severityForPhase(diffs)).toBe('major');
  });

  it('ignores in-band metrics when picking the worst', () => {
    const diffs = [
      { name: 'a', diff: diff({ inBand: true, deltaFromMean: 99 }) },
      { name: 'b', diff: diff({ inBand: false, deltaFromMean: 3 }) },
    ];
    expect(severityForPhase(diffs)).toBe('minor');
  });
});
