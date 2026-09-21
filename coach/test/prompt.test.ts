import { describe, expect, it } from 'vitest';
import { buildSystemPrompt, buildUserPayload } from '../src/prompt';
import { groupDiffByPhase } from '../src/contract';
import { makeDiff, makeSkill } from './fixtures';

describe('buildSystemPrompt', () => {
  it('names the specific skill rather than hardcoding one sport', () => {
    const prompt = buildSystemPrompt(makeSkill());
    expect(prompt).toContain('Basketball Free Throw coach');
  });

  it('reads correctly for a differently-named skill with no other change', () => {
    const prompt = buildSystemPrompt({ ...makeSkill(), name: 'Soccer Penalty Kick' });
    expect(prompt).toContain('Soccer Penalty Kick coach');
    expect(prompt).not.toContain('basketball');
  });

  it('tells the model it may not assert a mechanism absent from that copy', () => {
    expect(buildSystemPrompt(makeSkill())).toMatch(/may not assert a mechanism/i);
  });

  it('frames the coach as physically present, not a report writer', () => {
    expect(buildSystemPrompt(makeSkill())).toMatch(/standing next to/i);
  });

  it('bans stock hedging and filler phrases outright', () => {
    const prompt = buildSystemPrompt(makeSkill());
    expect(prompt).toMatch(/it's important to note/i);
    expect(prompt).toMatch(/do not write/i);
  });

  it('asks for a drill rationale tied to the specific attempt when drills exist', () => {
    expect(buildSystemPrompt(makeSkill())).toMatch(/drillRationale/);
  });

  it('drops the drill rationale instruction along with drillNames when there are no drills', () => {
    const withoutDrills = buildSystemPrompt({ ...makeSkill(), drills: [] });
    expect(withoutDrills).not.toMatch(/drillRationale/);
  });

  it('tells the model never to cite a measured value, range or unit in prose', () => {
    const prompt = buildSystemPrompt(makeSkill());
    expect(prompt).toMatch(/never cite a measured value/i);
    expect(prompt).not.toMatch(/cite the measured value against the reference/i);
  });

  // Hardcoded, not derived from FIELD_BUDGETS: this is the tripwire that
  // forces a cap change (coach/src/budgets.ts) to be reflected here too,
  // even though the prompt string itself already picks the number up live
  // via template interpolation.
  it('states each field cap as a word count the model can read', () => {
    const prompt = buildSystemPrompt(makeSkill());
    expect(prompt).toContain('headline: at most 6 words');
    expect(prompt).toContain('observation: one sentence, at most 14 words');
    expect(prompt).toContain('correction: one sentence, at most 14 words');
    expect(prompt).toContain('at most 20 words');
    expect(prompt).toMatch(/cue: at most 8 words/);
  });
});

describe('buildUserPayload', () => {
  it('gives the model the authored mechanism copy for every metric', () => {
    const skill = makeSkill();
    const payload = buildUserPayload(groupDiffByPhase(makeDiff(), skill.phaseOrder), skill, null) as any;
    for (const phase of payload.measured_diffs) {
      for (const metric of phase.metrics) {
        expect(metric.why_it_matters).toBeTruthy();
      }
    }
  });
});

describe('buildUserPayload — band fit', () => {
  it('carries a computed band_fit for every metric', () => {
    const skill = makeSkill();
    const payload = buildUserPayload(groupDiffByPhase(makeDiff(), skill.phaseOrder), skill, null) as any;
    const dip = payload.measured_diffs.find((g: any) => g.phase === 'dip');
    // kneeBend: 120 against a mean of 118 in [112, 124] - a third of the way out.
    expect(dip.metrics[0].band_fit).toBe('locked');
    const setup = payload.measured_diffs.find((g: any) => g.phase === 'setup');
    // Out of band, so tightness has no answer.
    expect(setup.metrics[0].band_fit).toBe('unknown');
  });
});
