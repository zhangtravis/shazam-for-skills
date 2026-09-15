import { describe, expect, it } from 'vitest';
import { allowedDriftSkills } from '../verifyReferencePhases';

const SKILLS = ['basketball-free-throw', 'golf-iron-swing', 'tennis-forehand'];

describe('allowedDriftSkills', () => {
  it('is empty without the flag, so every skill gates', () => {
    expect(allowedDriftSkills(['--fail-on-drift'], SKILLS)).toEqual(new Set());
  });

  it('exempts exactly the named skills', () => {
    expect(allowedDriftSkills(['--fail-on-drift', '--allow-drift', 'tennis-forehand'], SKILLS)).toEqual(new Set(['tennis-forehand']));
  });

  it('rejects a typo rather than exempting nothing', () => {
    expect(() => allowedDriftSkills(['--allow-drift', 'tennis-forhand'], SKILLS)).toThrow(/unknown: tennis-forhand/);
    expect(() => allowedDriftSkills(['--allow-drift'], SKILLS)).toThrow(/needs known skill ids/);
  });
});
