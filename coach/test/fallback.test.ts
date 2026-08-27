import { describe, expect, it } from 'vitest';
import type { DiffResult } from 'pipeline';
import { groupDiffByPhase } from '../src/contract';
import { fallbackCoaching } from '../src/fallback';
import { makeDiff, makeSkill } from './fixtures';

describe('fallbackCoaching', () => {
  it('produces feedback for every phase with no priority joints', () => {
    const result = fallbackCoaching(groupDiffByPhase(makeDiff(), makeSkill().phaseOrder), makeSkill());
    expect(result.source).toBe('fallback');
    expect(Object.keys(result.perPhaseFeedback).sort()).toEqual(['dip', 'followThrough', 'release', 'setup']);
    for (const phase of Object.values(result.perPhaseFeedback)) {
      expect(phase!.priorityJoint).toBeNull();
      expect(phase!.feedback.length).toBeGreaterThan(0);
    }
  });

  it('cites the worst out-of-band metric with measured values', () => {
    const result = fallbackCoaching(groupDiffByPhase(makeDiff(), makeSkill().phaseOrder), makeSkill());
    // release: elbow extension delta (-13) beats elbow flare delta (+10)
    expect(result.perPhaseFeedback.release!.feedback).toContain('Elbow extension');
    expect(result.perPhaseFeedback.release!.feedback).toContain('158');
  });

  it('praises in-band phases instead of inventing flaws', () => {
    const result = fallbackCoaching(groupDiffByPhase(makeDiff(), makeSkill().phaseOrder), makeSkill());
    expect(result.perPhaseFeedback.dip!.feedback).toMatch(/within the reference range/i);
  });

  it('selects drills that target flagged metrics (fixes) and never a progress note', () => {
    const result = fallbackCoaching(groupDiffByPhase(makeDiff(), makeSkill().phaseOrder), makeSkill());
    expect(result.drillNames).toHaveLength(2);
    expect(result.drillNames).toContain('Wall form shooting'); // fixes elbowFlare
    expect(result.progressNote).toBeNull();
  });

  it('handles an all-in-band attempt gracefully', () => {
    const diff = makeDiff();
    const allGood = Object.fromEntries(
      Object.entries(diff).map(([k, v]) => [k, { ...v, inBand: true }]),
    ) as DiffResult;
    const result = fallbackCoaching(groupDiffByPhase(allGood, makeSkill().phaseOrder), makeSkill());
    expect(result.overallFeedback).toMatch(/inside the reference range/i);
    expect(result.drillNames).toHaveLength(2); // still returns a practice plan
  });
});
