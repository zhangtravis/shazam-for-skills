import type { SkillDefinition } from 'pipeline';
import { validateSkill } from './validate';

/** Hosted functions receive immutable deployment content, not a laptop path. */
export function createBundledRegistry(definitions: SkillDefinition[]) {
  const skills = new Map<string, SkillDefinition>();
  for (const definition of definitions) {
    if (skills.has(definition.id)) throw new Error(`Duplicate skill id: ${definition.id}`);
    skills.set(definition.id, validateSkill(definition));
  }
  return {
    listSkillIds: () => [...skills.keys()],
    loadSkill(id: string): SkillDefinition {
      const skill = skills.get(id);
      if (!skill) throw new Error(`skill-registry: no skill file for "${id}"`);
      return skill;
    },
  };
}
