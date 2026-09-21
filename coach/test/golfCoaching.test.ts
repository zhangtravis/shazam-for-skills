import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { groupDiffByPhase } from '../src/contract';
import { fallbackCoaching } from '../src/fallback';
import { generateFeedback } from '../src/index';
import { fakeClient, toolUseResponse } from './fixtures';
import type { DiffResult } from 'pipeline';
import type { SkillConfig } from '../src/types';

/** Golf's real declaration, mirrored from content/skills/golf-iron-swing.json.
 * Structural, not loaded: coach does no file I/O. */
function golfSkill(): SkillConfig {
  return {
    id: 'golf-iron-swing',
    name: 'Golf iron swing (down the line)',
    instructions: ['Film from down the line.'],
    // A representative slice of the real catalog in
    // content/skills/golf-iron-swing.json, enough to prove `fixes` targeting.
    // Golf shipped `drillCatalog: []` for a while, which was legitimate but
    // meant the fallback path had no practice plan to offer at all.
    drills: [
      { name: 'Chair drill', why: 'Stops the hips thrusting toward the ball.', how: 'Half-speed swings keeping contact with a chair.', fixes: ['earlyExtension', 'spineTiltAtImpact'] },
      { name: 'Alignment stick down the spine', why: 'A physical reference for address tilt.', how: 'Stick down the spine, check in a mirror.', fixes: ['spineTilt'] },
      { name: 'Nose-over-the-ball pivots', why: 'Keeps the head over its starting point.', how: 'Quarter-speed pivots watching a mirror dot.', fixes: ['headSway'] },
    ],
    phaseOrder: ['address', 'top', 'impact', 'finish'],
    metrics: [
      { name: 'spineTilt', label: 'Spine tilt at address', unit: 'deg', whyItMatters: 'Address tilt sets the angle of attack.' },
      { name: 'spineTiltAtImpact', label: 'Spine tilt at impact', unit: 'deg', whyItMatters: 'Spine tilt at impact determines how the energy transfers.' },
      { name: 'earlyExtension', label: 'Hip thrust toward the ball', unit: 'ratio', whyItMatters: 'Hip thrust changes the strike pattern.' },
      { name: 'headSway', label: 'Head sway', unit: 'ratio', whyItMatters: 'Head sway affects balance and consistency.' },
      { name: 'handHeightAtTop', label: 'Hand height at the top', unit: 'ratio', whyItMatters: 'Hand height sets the swing plane.' },
    ],
  };
}

/** Values in the range the real 5-clip band produced (spineTilt mean 20.77,
 * handHeightAtTop mean 1.70), with two metrics pushed out of band. */
function golfDiff(): DiffResult {
  return {
    spineTilt: { phase: 'address', userValue: 28.4, referenceMean: 20.8, referenceRange: [18.7, 24.8], deltaFromMean: 7.6, inBand: false },
    handHeightAtTop: { phase: 'top', userValue: 1.68, referenceMean: 1.70, referenceRange: [1.62, 2.05], deltaFromMean: -0.02, inBand: true },
    spineTiltAtImpact: { phase: 'impact', userValue: 19.0, referenceMean: 19.0, referenceRange: [15.8, 26.4], deltaFromMean: 0, inBand: true },
    earlyExtension: { phase: 'impact', userValue: 0.21, referenceMean: 0.05, referenceRange: [0.004, 0.079], deltaFromMean: 0.16, inBand: false },
    headSway: { phase: 'impact', userValue: -0.04, referenceMean: -0.04, referenceRange: [-0.12, 0.003], deltaFromMean: 0, inBand: true },
  } as unknown as DiffResult;
}

describe('golf produces real coaching', () => {
  // Golf's real metric labels are long ("Hip thrust toward the ball", "Spine
  // tilt at address") and the fallback templates splice them in, so trimming
  // to a first sentence (and here, a required headline staying over budget)
  // is expected on this fixture - see fallback.test.ts's own coverage of
  // that mechanism. Not what these tests are about.
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    warn.mockRestore();
  });

  it('groups golf diffs into golf phases', () => {
    const groups = groupDiffByPhase(golfDiff(), golfSkill().phaseOrder);
    // `finish` has no metric declared, so it is absent - that is correct,
    // not the silent-empty bug (which produced ZERO groups).
    expect(groups.map((g) => g.phase)).toEqual(['address', 'top', 'impact']);
  });

  it('emits non-empty per-phase feedback naming golf metrics', () => {
    const skill = golfSkill();
    const out = fallbackCoaching(groupDiffByPhase(golfDiff(), skill.phaseOrder), skill);
    expect(Object.keys(out.perPhaseFeedback)).toEqual(['address', 'top', 'impact']);
    for (const fb of Object.values(out.perPhaseFeedback)) {
      expect(fb!.observation.length).toBeGreaterThan(0);
    }
    // The regression this whole plan exists for: before it, this was `{}`.
    expect(out.perPhaseFeedback.address!.observation).toContain('Spine tilt at address');
    expect(out.perPhaseFeedback.impact!.observation).toContain('Hip thrust toward the ball');
    expect(out.overallFeedback.length).toBeGreaterThan(0);
  });

  // golfDiff() has spineTilt and earlyExtension out of band; headSway is in
  // band. fallback.ts prefers drills whose `fixes` name a flagged metric, so
  // the head-sway drill must not be offered ahead of the two that apply.
  it('offers the golf drills that target the flagged metrics', () => {
    const skill = golfSkill();
    const out = fallbackCoaching(groupDiffByPhase(golfDiff(), skill.phaseOrder), skill);
    expect(out.drillNames).toEqual(['Chair drill', 'Alignment stick down the spine']);
  });

  it('produces the widened per-phase shape via Claude, deriving severity from the diff', async () => {
    const skill = golfSkill();
    const grouped = groupDiffByPhase(golfDiff(), skill.phaseOrder);
    const input = {
      phases: grouped.map((g) => ({
        phase: g.phase,
        headline: `${g.phase} headline`,
        observation: `${g.phase} observation`,
        whyItMatters: g.phase === 'impact' ? 'The hips thrusting toward the ball steal power from the strike.' : 'why',
        correction: 'correction',
        priorityJoint: 'hip',
      })),
      overallFeedback: 'overall',
      drillNames: ['Chair drill'],
      progressNote: null,
    };
    const out = await generateFeedback({
      diff: golfDiff(),
      skill,
      client: fakeClient(toolUseResponse(input)),
    });

    expect(out.perPhaseFeedback.impact!.headline).toBeTruthy();
    expect(out.perPhaseFeedback.impact!.whyItMatters).toContain('hips');
    expect(out.perPhaseFeedback.impact!.severity).toBe('major');
    // `finish` is detected as a phase but declares no metrics (finishHold was
    // deferred for want of ground truth to tune dropMargin), so groupDiffByPhase
    // omits it entirely - see the phaseOrder assertion above. It therefore never
    // reaches parseResult and gets no entry at all, which is why the card renders
    // "Not measured for this skill yet" for it rather than a verdict.
    expect(out.perPhaseFeedback.finish).toBeUndefined();
  });
});
