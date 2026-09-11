import { describe, it, expect } from 'vitest';
import { createBundledRegistry } from '../src/bundled';
import { loadSkill } from '../src/load';

describe('deployment skill registry', () => {
  it('uses the same validated definitions as disk consumers', () => {
    const skill = loadSkill('golf-iron-swing');
    const registry = createBundledRegistry([skill]);
    expect(registry.listSkillIds()).toEqual([skill.id]);
    expect(registry.loadSkill(skill.id)).toEqual(skill);
  });
  it('supports empty content and rejects unknown ids', () => {
    const registry = createBundledRegistry([]);
    expect(registry.listSkillIds()).toEqual([]);
    expect(() => registry.loadSkill('../secret')).toThrow('no skill');
  });
  it('rejects duplicates and invalid content before serving requests', () => {
    const skill = loadSkill('golf-iron-swing');
    expect(() => createBundledRegistry([skill, skill])).toThrow('Duplicate');
    expect(() => createBundledRegistry([{ ...skill, phaseOrder: [] }])).toThrow('phaseOrder');
  });
  it('rejects filesystem traversal in the development loader', () => {
    expect(() => loadSkill('../skills/golf-iron-swing')).toThrow('Invalid skill id');
  });
});
