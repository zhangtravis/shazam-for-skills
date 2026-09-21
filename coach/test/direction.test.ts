import { describe, expect, it, vi } from 'vitest';
import type { DiffResult } from 'pipeline';
import { drillTargetsMiss, groupDiffByPhase, outOfBandSide, whyItMattersFor } from '../src/contract';
import { generateFeedback } from '../src/index';
import { fakeClient, toolUseResponse } from './fixtures';
import { fallbackCoaching } from '../src/fallback';
import { buildSystemPrompt, buildUserPayload } from '../src/prompt';
import type { SkillConfig } from '../src/types';

// The real case that motivated this (attempt 2026-09-17 22:55): elbow at
// contact 152 against a forehand band of [101, 151] - a STRAIGHTER arm than
// the range - coached as "an elbow that's still bent here... let the arm finish
// straightening", because the only copy the coach had described the bent side.
const BENT_SIDE = 'A forehand transfers speed into the ball through a lengthening arm - an elbow that is still noticeably bent at contact is absorbing power rather than delivering it.';
const STRAIGHT_SIDE = 'An arm straighter at contact than the reference means the ball is being met out at full reach.';

function forehand(withDirections = true): SkillConfig {
  return {
    id: 'tennis-forehand',
    name: 'Tennis Forehand',
    instructions: [],
    drills: [],
    phaseOrder: ['ready', 'contact'],
    metrics: [
      { name: 'stanceWidthAtReady', label: 'Stance width at ready', unit: 'ratio', whyItMatters: 'Stance copy.' },
      {
        name: 'elbowAngleAtContact', label: 'Elbow extension at contact', unit: 'deg', whyItMatters: BENT_SIDE,
        ...(withDirections ? { directions: { above: { label: 'Straighter arm', whyItMatters: STRAIGHT_SIDE }, below: { label: 'More bent arm', whyItMatters: BENT_SIDE } } } : {}),
      },
    ],
  };
}

function diff(userValue: number): DiffResult {
  return {
    stanceWidthAtReady: { phase: 'ready', userValue: 1.9, referenceMean: 1.35, referenceRange: [0.25, 2.45], deltaFromMean: 0.55, inBand: true },
    elbowAngleAtContact: { phase: 'contact', userValue, referenceMean: 125.89, referenceRange: [100.89, 150.89], deltaFromMean: userValue - 125.89, inBand: userValue >= 100.89 && userValue <= 150.89 },
  } as unknown as DiffResult;
}

function contactMetric(userValue: number, skill = forehand()) {
  const payload = buildUserPayload(groupDiffByPhase(diff(userValue), skill.phaseOrder), skill, null) as any;
  const contact = payload.measured_diffs.find((p: { phase: string }) => p.phase === 'contact');
  return { contact, metric: contact.metrics[0] };
}

describe('outOfBandSide', () => {
  it('reads the side off the band edges', () => {
    expect(outOfBandSide(diff(152).elbowAngleAtContact!)).toBe('above');
    expect(outOfBandSide(diff(90).elbowAngleAtContact!)).toBe('below');
    expect(outOfBandSide(diff(130).elbowAngleAtContact!)).toBeNull();
  });

  it('uses the edge, not the sign of the delta, on a band clamped asymmetric', () => {
    // Mean 170 with the band clamped at 180 on top: 169 is BELOW the mean yet
    // still in band; 150 is below the lower edge.
    const clamped = { phase: 'x', userValue: 150, referenceMean: 170, referenceRange: [155, 180] as [number, number], deltaFromMean: -20, inBand: false };
    expect(outOfBandSide(clamped)).toBe('below');
  });

  it('falls back to the delta on a zero-width band', () => {
    const single = { phase: 'x', userValue: 12, referenceMean: 10, referenceRange: [10, 10] as [number, number], deltaFromMean: 2, inBand: false };
    expect(outOfBandSide(single)).toBe('above');
  });
});

describe('whyItMattersFor', () => {
  it("uses the side's own copy, and the two-sided copy when there is none", () => {
    const info = forehand().metrics[1]!;
    expect(whyItMattersFor(info, 'above')).toBe(STRAIGHT_SIDE);
    expect(whyItMattersFor(info, 'below')).toBe(BENT_SIDE);
    expect(whyItMattersFor(info, null)).toBe(BENT_SIDE);
    expect(whyItMattersFor(forehand(false).metrics[1]!, 'above')).toBe(BENT_SIDE);
  });
});

describe('coach payload - which side the athlete missed on', () => {
  it('hands the coach the straight-arm copy and names the side for a too-straight arm', () => {
    const { metric } = contactMetric(152);
    expect(metric.why_it_matters).toBe(STRAIGHT_SIDE);
    expect(metric.side_of_range).toBe('above_range');
    expect(metric.side_meaning).toBe('Straighter arm');
  });

  it('hands the coach the bent-arm copy for a too-bent arm', () => {
    const { metric } = contactMetric(90);
    expect(metric.why_it_matters).toBe(BENT_SIDE);
    expect(metric.side_of_range).toBe('below_range');
    expect(metric.side_meaning).toBe('More bent arm');
  });

  it('still names the side in plain numbers-free words when a metric declares no directions', () => {
    const { metric } = contactMetric(152, forehand(false));
    expect(metric.side_of_range).toBe('above_range');
    expect(metric.side_meaning).toBe('higher than the reference range');
  });

  it('carries each phase severity, so a 1-degree miss is weighed as minor', () => {
    expect(contactMetric(152).contact.severity).toBe('minor');
    expect(contactMetric(185).contact.severity).toBe('major');
  });

  it('adds no side to an in-band metric', () => {
    const skill = forehand();
    const payload = buildUserPayload(groupDiffByPhase(diff(152), skill.phaseOrder), skill, null) as any;
    const ready = payload.measured_diffs.find((p: { phase: string }) => p.phase === 'ready');
    expect(ready.metrics[0].side_of_range).toBeUndefined();
  });

  it('tells the model to write about that side only, and to weigh minor misses as small', () => {
    const prompt = buildSystemPrompt(forehand());
    expect(prompt).toMatch(/side_of_range/);
    expect(prompt).toMatch(/Never describe the opposite fault/);
    expect(prompt).toMatch(/small adjustment/);
  });
});

describe('fallback coaching - same side rule without a model', () => {
  it("quotes the straight-arm copy and names the side in the headline", () => {
    // The 'ready' phase's clean-phase keepDoing line trims to its first
    // sentence for this fixture's label length (expected, see
    // fallback.test.ts) - not what this test is about.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const output = fallbackCoaching(groupDiffByPhase(diff(152), forehand().phaseOrder), forehand());
    const contact = output.perPhaseFeedback.contact!;
    expect(contact.whyItMatters).toBe(STRAIGHT_SIDE);
    expect(contact.headline).toBe('Straighter arm than the reference');
    expect(contact.correction).toMatch(/bring it down/);
    warn.mockRestore();
  });
});

describe('drill relevance - no drill for a flaw the athlete does not have', () => {
  const skillWithDrills: SkillConfig = {
    ...forehand(),
    drills: [
      { name: 'Wall extension drill', why: 'straighten a bent arm', how: 'h', fixes: ['elbowAngleAtContact'], side: 'below' },
      { name: 'Soft-elbow contact freezes', why: 'soften a locked arm', how: 'h', fixes: ['elbowAngleAtContact'], side: 'above' },
      { name: 'Stance drill', why: 'w', how: 'h', fixes: ['stanceWidthAtReady'] },
    ],
  };
  const all = (userValue: number) => new Map(groupDiffByPhase(diff(userValue), ['ready', 'contact']).flatMap((g) => g.diffs.map(({ name, diff: dd }) => [name, dd] as const)));

  it('matches a drill only to a metric missed on the side it corrects', () => {
    const [bent, soft, stance] = skillWithDrills.drills;
    expect(drillTargetsMiss(bent!, all(152))).toBe(false);
    expect(drillTargetsMiss(soft!, all(152))).toBe(true);
    expect(drillTargetsMiss(bent!, all(90))).toBe(true);
    // In band: nothing to fix, whatever side the drill declares.
    expect(drillTargetsMiss(stance!, all(152))).toBe(false);
  });

  it("drops the model's irrelevant pick, and the rationale written about it", async () => {
    const input = {
      phases: [
        { phase: 'ready', headline: 'Base is set', observation: 'Clean.', whyItMatters: null, correction: null, keepDoing: 'k', workOnNext: null, priorityJoint: null },
        { phase: 'contact', headline: 'Arm locked out', observation: 'o', whyItMatters: 'w', correction: 'c', keepDoing: null, workOnNext: null, priorityJoint: 'elbow' },
      ],
      overallFeedback: 'f',
      drillNames: ['Wall extension drill', 'Soft-elbow contact freezes'],
      drillRationale: 'Wall extension straightens the arm; soft-elbow freezes...',
      progressNote: null,
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const result = await generateFeedback({ diff: diff(152), skill: skillWithDrills, client: fakeClient(toolUseResponse(input)) });
    expect(result.drillNames).toEqual(['Soft-elbow contact freezes']);
    expect(result.drillRationale).toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Wall extension drill'));
    warn.mockRestore();
  });

  it('the fallback picks only the matching drill on a flaw, and pads only on a clean rep', () => {
    // Same incidental clean-phase warn as above on 'ready' - expected here too.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(fallbackCoaching(groupDiffByPhase(diff(152), ['ready', 'contact']), skillWithDrills).drillNames).toEqual(['Soft-elbow contact freezes']);
    expect(fallbackCoaching(groupDiffByPhase(diff(130), ['ready', 'contact']), skillWithDrills).drillNames).toHaveLength(2);
    warn.mockRestore();
  });

  it('shows the model what each drill fixes, and on which side', () => {
    const payload = buildUserPayload(groupDiffByPhase(diff(152), ['ready', 'contact']), skillWithDrills, null) as any;
    expect(payload.drill_catalog[0]).toMatchObject({ fixes: ['elbowAngleAtContact'], fixes_side: 'below_range' });
    expect(payload.drill_catalog[2].fixes_side).toBeUndefined();
  });

  it('tells the model never to write payload field names', () => {
    expect(buildSystemPrompt(forehand())).toMatch(/Never write a payload field name/);
  });
});
