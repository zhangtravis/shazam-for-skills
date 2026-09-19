import { describe, expect, it } from 'vitest';
import { phaseCue } from './phaseCue';

const base = { severity: 'major', headline: 'h', observation: 'o', whyItMatters: 'w', correction: null, keepDoing: null, workOnNext: null, priorityJoint: null } as const;

describe('phaseCue', () => {
  it('prefers the coach cue', () => expect(phaseCue({ ...base, cue: 'Elbow up early', correction: 'Long text. More.' })).toBe('Elbow up early'));
  it('falls back to the first sentence of correction on a legacy row', () =>
    expect(phaseCue({ ...base, correction: 'Punch the elbow through. Then relax the wrist.' })).toBe('Punch the elbow through.'));
  it('falls back to workOnNext on a clean legacy row', () =>
    expect(phaseCue({ ...base, severity: 'good', workOnNext: 'Stay tall at finish! Keep it.' })).toBe('Stay tall at finish!'));
  it('uses the fallback when the cue was nulled for length', () =>
    expect(phaseCue({ ...base, cue: null, correction: 'Load the hips.' })).toBe('Load the hips.'));
  it('is null with nothing to say, or no feedback', () => {
    expect(phaseCue({ ...base })).toBeNull();
    expect(phaseCue(undefined)).toBeNull();
  });
});
