import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DiffResult } from 'pipeline';
import { FIELD_BUDGETS } from '../src/budgets';
import { groupDiffByPhase, metricInfoFor } from '../src/contract';
import { fallbackCoaching } from '../src/fallback';
import { makeDiff, makeSkill } from './fixtures';

function wordCount(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

// makeDiff()'s fixture flags five metrics with real-length labels, which
// legitimately overruns FIELD_BUDGETS.drillRationale on every call that
// doesn't narrow the diff down first - see the two drillRationale tests
// below. That is an EXPECTED warn on most tests in this file, not a bug to
// silence individually each time; spy on it here so a real, unexpected warn
// still shows up as a spy call a test can assert on, but doesn't spam stderr.
let warnSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  warnSpy.mockRestore();
});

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

  it('gives every phase a null cue - deterministic text has no feel-cue to give', () => {
    const result = fallbackCoaching(groupDiffByPhase(makeDiff(), makeSkill().phaseOrder), makeSkill());
    for (const phase of Object.values(result.perPhaseFeedback)) {
      expect(phase!.cue).toBeNull();
    }
  });

  it('names the worst out-of-band metric by name and side, never by value', () => {
    const result = fallbackCoaching(groupDiffByPhase(makeDiff(), makeSkill().phaseOrder), makeSkill());
    // release: elbow extension delta (-13) beats elbow flare delta (+10)
    expect(result.perPhaseFeedback.release!.observation).toContain('Elbow extension');
    expect(result.perPhaseFeedback.release!.observation).not.toMatch(/\d/);
  });

  it('praises in-band phases instead of inventing flaws', () => {
    const result = fallbackCoaching(groupDiffByPhase(makeDiff(), makeSkill().phaseOrder), makeSkill());
    expect(result.perPhaseFeedback.dip!.observation).toMatch(/within the reference range/i);
  });

  it('names what to keep and what to work on next on a clean phase', () => {
    const diff = makeDiff();
    // Two in-band metrics in one phase: knee bend sits on the mean (locked),
    // elbow flare rides the top edge of [0, 4].
    diff.kneeBend = { ...diff.kneeBend!, phase: 'dip', userValue: 118, deltaFromMean: 0, inBand: true };
    diff.elbowFlare = { ...diff.elbowFlare!, phase: 'dip', userValue: 3.8, referenceMean: 2, referenceRange: [0, 4], deltaFromMean: 1.8, inBand: true };
    const dip = fallbackCoaching(groupDiffByPhase(diff, makeSkill().phaseOrder), makeSkill()).perPhaseFeedback.dip!;

    expect(dip.severity).toBe('good');
    expect(dip.keepDoing).toContain('Knee bend');
    expect(dip.workOnNext).toContain('Elbow flare from vertical');
    // Short by design (see FIELD_BUDGETS.workOnNext) - no appended mechanism
    // copy the way the flawed path's whyItMatters still carries one.
    expect(dip.workOnNext).not.toMatch(/\d/);
  });

  it('states no number on a clean phase', () => {
    const diff = makeDiff();
    diff.elbowFlare = { ...diff.elbowFlare!, phase: 'dip', userValue: 3.8, referenceMean: 2, referenceRange: [0, 4], deltaFromMean: 1.8, inBand: true };
    const dip = fallbackCoaching(groupDiffByPhase(diff, makeSkill().phaseOrder), makeSkill()).perPhaseFeedback.dip!;
    // Nothing is out of band here, so a measurement reads as a flaw the
    // athlete does not have.
    for (const text of [dip.observation, dip.keepDoing, dip.workOnNext]) {
      expect(text ?? '').not.toMatch(/\d/);
    }
  });

  it('keeps a lone in-band metric as what to repeat when it sits well inside', () => {
    // makeDiff's dip is kneeBend alone: 120 against a mean of 118 in [112, 124].
    const dip = fallbackCoaching(groupDiffByPhase(makeDiff(), makeSkill().phaseOrder), makeSkill()).perPhaseFeedback.dip!;
    expect(dip.keepDoing).toContain('Knee bend');
    expect(dip.workOnNext).toBeNull();
  });

  it('routes a lone in-band metric to work-on-next when it rides the edge', () => {
    // Tennis's `contact` is exactly this shape: one metric, clean, but close
    // to leaving the band - which is the whole point of saying anything.
    const diff = makeDiff();
    diff.kneeBend = { ...diff.kneeBend!, userValue: 123.5, deltaFromMean: 5.5, inBand: true };
    const dip = fallbackCoaching(groupDiffByPhase(diff, makeSkill().phaseOrder), makeSkill()).perPhaseFeedback.dip!;
    expect(dip.keepDoing).toBeNull();
    expect(dip.workOnNext).toContain('Knee bend');
  });

  it('gives no work-on-next when every metric in the phase is locked in', () => {
    const diff = makeDiff();
    diff.kneeBend = { ...diff.kneeBend!, phase: 'dip', userValue: 118, deltaFromMean: 0, inBand: true };
    diff.elbowFlare = { ...diff.elbowFlare!, phase: 'dip', userValue: 2.1, referenceMean: 2, referenceRange: [0, 4], deltaFromMean: 0.1, inBand: true };
    const dip = fallbackCoaching(groupDiffByPhase(diff, makeSkill().phaseOrder), makeSkill()).perPhaseFeedback.dip!;
    // Singling out the looser of two tight metrics invents a weakness.
    expect(dip.workOnNext).toBeNull();
  });

  it('leaves both clean-phase fields null on a phase with a real flaw', () => {
    const release = fallbackCoaching(groupDiffByPhase(makeDiff(), makeSkill().phaseOrder), makeSkill()).perPhaseFeedback.release!;
    expect(release.severity).not.toBe('good');
    expect(release.keepDoing).toBeNull();
    expect(release.workOnNext).toBeNull();
  });

  it('keeps both fields null when a clean phase has no rankable metric', () => {
    const diff = makeDiff();
    // Zero-width band: one reference clip, so there is no spread to sit inside.
    diff.followThroughHold = { ...diff.followThroughHold!, userValue: 0.4, deltaFromMean: 0, inBand: true };
    const phase = fallbackCoaching(groupDiffByPhase(diff, makeSkill().phaseOrder), makeSkill()).perPhaseFeedback.followThrough!;
    expect(phase.severity).toBe('good');
    expect(phase.keepDoing).toBeNull();
    expect(phase.workOnNext).toBeNull();
  });

  it('selects drills that target flagged metrics (fixes) and never a progress note', () => {
    const result = fallbackCoaching(groupDiffByPhase(makeDiff(), makeSkill().phaseOrder), makeSkill());
    expect(result.drillNames).toHaveLength(2);
    expect(result.drillNames).toContain('Wall form shooting'); // fixes elbowFlare
    expect(result.progressNote).toBeNull();
  });

  it('names the actual flagged metrics in the drill rationale when the list fits the cap', () => {
    const diff = makeDiff();
    // Only elbowFlare out of band; everything else pulled in band so the
    // rationale's metric list stays short enough to survive FIELD_BUDGETS.drillRationale.
    diff.elbowAngle = { ...diff.elbowAngle!, inBand: true, deltaFromMean: 0 };
    diff.stanceWidthRatio = { ...diff.stanceWidthRatio!, inBand: true, deltaFromMean: 0 };
    diff.releaseElbowExtension = { ...diff.releaseElbowExtension!, inBand: true, deltaFromMean: 0 };
    diff.followThroughHold = { ...diff.followThroughHold!, inBand: true, deltaFromMean: 0, referenceRange: [0.1, 0.5] };
    const result = fallbackCoaching(groupDiffByPhase(diff, makeSkill().phaseOrder), makeSkill());
    expect(result.drillRationale).toContain('Elbow flare from vertical');
  });

  it('nulls the drill rationale, warned, when the flagged list runs past its cap', () => {
    // makeDiff() flags elbowAngle, stanceWidthRatio, elbowFlare, releaseElbowExtension, followThroughHold -
    // five labels is more than FIELD_BUDGETS.drillRationale (12 words) can name in one sentence.
    const result = fallbackCoaching(groupDiffByPhase(makeDiff(), makeSkill().phaseOrder), makeSkill());
    expect(result.drillRationale).toBeNull();
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('drillRationale'));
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
    expect(release.observation).toContain('Elbow extension');
    expect(release.observation).not.toMatch(/\d/);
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

  it('never emits a digit anywhere in prose, flawed or clean', () => {
    const flawed = fallbackCoaching(groupDiffByPhase(makeDiff(), makeSkill().phaseOrder), makeSkill());
    const allGood = Object.fromEntries(
      Object.entries(makeDiff()).map(([k, v]) => [k, { ...v, inBand: true }]),
    ) as DiffResult;
    const clean = fallbackCoaching(groupDiffByPhase(allGood, makeSkill().phaseOrder), makeSkill());
    for (const result of [flawed, clean]) {
      for (const phase of Object.values(result.perPhaseFeedback)) {
        for (const text of [phase!.headline, phase!.observation, phase!.correction, phase!.keepDoing, phase!.workOnNext]) {
          expect(text ?? '').not.toMatch(/\d/);
        }
      }
      expect(result.overallFeedback).not.toMatch(/\d/);
      expect(result.drillRationale ?? '').not.toMatch(/\d/);
    }
  });

  it('keeps every generated field within its word cap (whyItMatters excepted - quoted verbatim, see fallback.ts)', () => {
    const result = fallbackCoaching(groupDiffByPhase(makeDiff(), makeSkill().phaseOrder), makeSkill());
    for (const phase of Object.values(result.perPhaseFeedback)) {
      expect(wordCount(phase!.headline)).toBeLessThanOrEqual(FIELD_BUDGETS.headline);
      expect(wordCount(phase!.observation)).toBeLessThanOrEqual(FIELD_BUDGETS.observation);
      if (phase!.correction) expect(wordCount(phase!.correction)).toBeLessThanOrEqual(FIELD_BUDGETS.correction);
      if (phase!.keepDoing) expect(wordCount(phase!.keepDoing)).toBeLessThanOrEqual(FIELD_BUDGETS.keepDoing);
      if (phase!.workOnNext) expect(wordCount(phase!.workOnNext)).toBeLessThanOrEqual(FIELD_BUDGETS.workOnNext);
    }
    expect(wordCount(result.overallFeedback)).toBeLessThanOrEqual(FIELD_BUDGETS.overallFeedback);
    if (result.drillRationale) expect(wordCount(result.drillRationale)).toBeLessThanOrEqual(FIELD_BUDGETS.drillRationale);
  });

  it('trims a long metric label to a standalone first sentence rather than nulling the field', () => {
    // Real content has labels this long - golf's earlyExtension is "Hip
    // thrust toward the ball" (5 words), which blows the keepDoing template's
    // full two-sentence form (14 words) but fits its first sentence alone.
    const longLabelSkill = {
      ...makeSkill(),
      metrics: makeSkill().metrics.map((m) => (m.name === 'kneeBend' ? { ...m, label: 'Hip thrust toward the ball' } : m)),
    };
    const dip = fallbackCoaching(groupDiffByPhase(makeDiff(), longLabelSkill.phaseOrder), longLabelSkill).perPhaseFeedback.dip!;
    expect(dip.keepDoing).toContain('Hip thrust toward the ball');
    expect(dip.keepDoing).not.toMatch(/Keep doing it/);
    expect(wordCount(dip.keepDoing!)).toBeLessThanOrEqual(FIELD_BUDGETS.keepDoing);
  });
});
