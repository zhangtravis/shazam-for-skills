import { describe, expect, it } from 'vitest';
import { fallbackFeedback, type DrillCatalogEntry } from '../src/coachOutput';
import { diffMetric } from '../src/diff';
import { makeToleranceBand } from './fixtures';
import type { DiffResult } from '../src/types';

const ALL_IN_BAND: DiffResult = {
  elbowAngle: diffMetric(100, makeToleranceBand('setup', 100, [90, 110])),
  stanceWidthRatio: diffMetric(1.0, makeToleranceBand('setup', 1.0, [0.9, 1.1])),
  kneeBend: diffMetric(150, makeToleranceBand('dip', 150, [140, 160])),
  elbowFlare: diffMetric(10, makeToleranceBand('release', 10, [5, 15])),
  releaseElbowExtension: diffMetric(160, makeToleranceBand('release', 160, [150, 170])),
  followThroughHold: diffMetric(0.3, makeToleranceBand('followThrough', 0.3, [0.2, 0.4])),
};

const CATALOG: DrillCatalogEntry[] = [
  { name: 'Knee drill', why: 'w', how: 'h', fixes: ['kneeBend'] },
  { name: 'Elbow drill', why: 'w', how: 'h', fixes: ['elbowAngle', 'elbowFlare'] },
  { name: 'Wrist drill', why: 'w', how: 'h', fixes: ['followThroughHold'] },
  { name: 'Stance drill', why: 'w', how: 'h', fixes: ['stanceWidthRatio'] },
];

describe('fallbackFeedback - always deterministic, source="fallback", no LLM call', () => {
  it('reports source="fallback" and progressNote=null unconditionally', () => {
    const result = fallbackFeedback(ALL_IN_BAND, CATALOG);
    expect(result.source).toBe('fallback');
    expect(result.progressNote).toBeNull();
  });

  it('when every metric is in-band, reports no priority joints and the "matches closely" overall message', () => {
    const result = fallbackFeedback(ALL_IN_BAND, CATALOG);
    expect(result.overallFeedback).toBe('Your form matches the reference closely across every measured phase.');
    for (const phase of Object.values(result.perPhaseFeedback)) {
      expect(phase!.priorityJoint).toBeNull();
    }
  });

  it('falls back to the first 3 catalog drills when no drill targets a flagged metric (nothing is flagged)', () => {
    const result = fallbackFeedback(ALL_IN_BAND, CATALOG);
    expect(result.drillNames).toEqual(CATALOG.slice(0, 3).map((d) => d.name));
  });

  it('flags the out-of-band metric\'s joint and mentions its label in the overall summary', () => {
    const diffs: DiffResult = { ...ALL_IN_BAND, kneeBend: diffMetric(120, makeToleranceBand('dip', 150, [140, 160])) };
    const result = fallbackFeedback(diffs, CATALOG);
    expect(result.perPhaseFeedback.dip!.priorityJoint).toBe('knee');
    expect(result.overallFeedback).toContain('knee bend');
  });

  it('picks the metric with the largest |deltaFromMean| as priority joint when multiple metrics in the same phase are out of band', () => {
    // both setup metrics out of band; elbowAngle deviates further than stanceWidthRatio
    const diffs: DiffResult = {
      ...ALL_IN_BAND,
      elbowAngle: diffMetric(70, makeToleranceBand('setup', 100, [90, 110])), // |delta|=30
      stanceWidthRatio: diffMetric(1.15, makeToleranceBand('setup', 1.0, [0.9, 1.1])), // |delta|=0.15
    };
    const result = fallbackFeedback(diffs, CATALOG);
    expect(result.perPhaseFeedback.setup!.priorityJoint).toBe('elbow');
  });

  it('only recommends drills whose `fixes` cover a flagged metric, when at least one exists', () => {
    const diffs: DiffResult = { ...ALL_IN_BAND, kneeBend: diffMetric(120, makeToleranceBand('dip', 150, [140, 160])) };
    const result = fallbackFeedback(diffs, CATALOG);
    expect(result.drillNames).toEqual(['Knee drill']);
  });

  it('phrases an in-band metric\'s sentence as "within the reference range"', () => {
    const result = fallbackFeedback(ALL_IN_BAND, CATALOG);
    expect(result.perPhaseFeedback.setup!.feedback).toContain('within the reference range');
  });

  it('phrases an out-of-band metric\'s sentence with the correct higher/lower direction', () => {
    const higherDiffs: DiffResult = { ...ALL_IN_BAND, kneeBend: diffMetric(180, makeToleranceBand('dip', 150, [140, 160])) };
    const lowerDiffs: DiffResult = { ...ALL_IN_BAND, kneeBend: diffMetric(100, makeToleranceBand('dip', 150, [140, 160])) };
    expect(fallbackFeedback(higherDiffs, CATALOG).perPhaseFeedback.dip!.feedback).toContain('higher than the reference');
    expect(fallbackFeedback(lowerDiffs, CATALOG).perPhaseFeedback.dip!.feedback).toContain('lower than the reference');
  });
});
