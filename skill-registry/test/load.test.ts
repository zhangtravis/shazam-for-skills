import { describe, expect, it } from 'vitest';
import { loadSkill, listSkillIds, validateSkill } from '../src/load';

describe('skill registry', () => {
  it('lists the skills present on disk', () => {
    expect(listSkillIds()).toContain('basketball-free-throw');
  });

  it('loads a skill by id', () => {
    expect(loadSkill('basketball-free-throw').name).toBe('Basketball Free Throw');
  });

  it('throws a pointed error for an unknown id', () => {
    expect(() => loadSkill('no-such-skill')).toThrow(/no skill file for "no-such-skill"/);
  });

  it('rejects a metric whose phase is not declared', () => {
    expect(() => validateSkill({
      ...loadSkill('basketball-free-throw'),
      metrics: [{ name: 'x', label: 'X', unit: 'deg', phase: 'nope', signal: 'elbowAngle',
                  tolerance: { tolerance: 1, ceiling: 2, min: 0 } }],
    })).toThrow(/phase "nope" is not declared/);
  });

  it('rejects a tolerance whose ceiling is below its tolerance', () => {
    const s = loadSkill('basketball-free-throw');
    expect(() => validateSkill({
      ...s,
      metrics: [{ ...s.metrics[0]!, tolerance: { tolerance: 25, ceiling: 10, min: 0 } }],
    })).toThrow(/ceiling .* below .* tolerance/);
  });
});
