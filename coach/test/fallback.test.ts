import { describe, expect, it } from 'vitest';
import type { DiffResult } from 'pipeline';
import { groupDiffByPhase, metricInfoFor } from '../src/contract';
import { fallbackCoaching } from '../src/fallback';
import { makeDiff, makeSkill } from './fixtures';

describe('fallbackCoaching', () => {
  it('produces feedback for every phase with no priority joints', () => {
    const result = fallbackCoaching(groupDiffByPhase(makeDiff(), makeSkill().phaseOrder), makeSkill());
    expect(result.source).toBe('fallback');
    expect(Object.keys(result.perPhaseFeedback).sort()).toEqual(['dip', 'followThrough', 'release', 'setup']);
    for (const phase of Object.values(result.perPhaseFeedback)) {
      expect(phase!.priorityJoint).toBeNull();
      expect(phase!.observation.length).toBeGreaterThan(0);
    }
  });

  it('cites the worst out-of-band metric with measured values', () => {
    const result = fallbackCoaching(groupDiffByPhase(makeDiff(), makeSkill().phaseOrder), makeSkill());
    // release: elbow extension delta (-13) beats elbow flare delta (+10)
    expect(result.perPhaseFeedback.release!.observation).toContain('Elbow extension');
    expect(result.perPhaseFeedback.release!.observation).toContain('158');
  });

  it('praises in-band phases instead of inventing flaws', () => {
    const result = fallbackCoaching(groupDiffByPhase(makeDiff(), makeSkill().phaseOrder), makeSkill());
    expect(result.perPhaseFeedback.dip!.observation).toMatch(/within the reference range/i);
  });

  it('selects drills that target flagged metrics (fixes) and never a progress note', () => {
    const result = fallbackCoaching(groupDiffByPhase(makeDiff(), makeSkill().phaseOrder), makeSkill());
    expect(result.drillNames).toHaveLength(2);
    expect(result.drillNames).toContain('Wall form shooting'); // fixes elbowFlare
    expect(result.progressNote).toBeNull();
  });

  it('names the actual flagged metrics in the drill rationale', () => {
    const result = fallbackCoaching(groupDiffByPhase(makeDiff(), makeSkill().phaseOrder), makeSkill());
    // makeDiff() flags elbowAngle, stanceWidthRatio, elbowFlare, releaseElbowExtension, followThroughHold.
    expect(result.drillRationale).toContain('Elbow angle');
    expect(result.drillRationale).toContain('Follow-through hold');
  });

  it('handles an all-in-band attempt gracefully', () => {
    const diff = makeDiff();
    const allGood = Object.fromEntries(
      Object.entries(diff).map(([k, v]) => [k, { ...v, inBand: true }]),
    ) as DiffResult;
    const result = fallbackCoaching(groupDiffByPhase(allGood, makeSkill().phaseOrder), makeSkill());
    expect(result.overallFeedback).toMatch(/inside the reference range/i);
    expect(result.drillNames).toHaveLength(2); // still returns a practice plan
    expect(result.drillRationale).toMatch(/nothing flagged/i);
  });

  it('never gives a rationale for zero drills', () => {
    const noDrills = { ...makeSkill(), drills: [] };
    const result = fallbackCoaching(groupDiffByPhase(makeDiff(), noDrills.phaseOrder), noDrills);
    expect(result.drillNames).toEqual([]);
    expect(result.drillRationale).toBeNull();
  });

  it('fills every widened field without a model call', () => {
    const skill = makeSkill();
    const grouped = groupDiffByPhase(makeDiff(), skill.phaseOrder);
    const result = fallbackCoaching(grouped, skill);
    const release = result.perPhaseFeedback.release!;
    expect(release.severity).toBe('major');
    expect(release.headline).toContain('Elbow extension');
    expect(release.observation).toContain('158');
    expect(release.whyItMatters).toBe(metricInfoFor(skill, 'releaseElbowExtension').whyItMatters);
    // correction is direction-aware: releaseElbowExtension delta (-13) is below, so should say "up"
    expect(release.correction).toContain('up');
    expect(release.priorityJoint).toBeNull();
  });

  it('keeps a clean phase reinforcing and nulls its mechanism and correction', () => {
    const skill = makeSkill();
    const grouped = groupDiffByPhase(makeDiff(), skill.phaseOrder);
    const result = fallbackCoaching(grouped, skill);
    const dip = result.perPhaseFeedback.dip!;
    expect(dip.severity).toBe('good');
    expect(dip.observation).toMatch(/within the reference range/i);
    expect(dip.whyItMatters).toBeNull();
    expect(dip.correction).toBeNull();
  });
});
