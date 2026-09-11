// The one place a skill file is read off disk and validated before a
// runtime consumer (api, workers, scripts) uses it. pipeline/ stays pure -
// no fs, no network - so this package is where that boundary is crossed.
// Every runtime consumer of a SkillDefinition should go through loadSkill
// rather than hand-rolling its own fs.readFileSync, so the validation below
// runs exactly once, in exactly one place, for every path a skill can be
// reached by.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SkillDefinition } from 'pipeline';
import { validateSkill } from './validate';
export { validateSkill } from './validate';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// skill-registry/src/load.ts -> repo root -> content/skills
const SKILLS_DIR = path.join(HERE, '..', '..', 'content', 'skills');

function skillFilePath(id: string): string {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)) throw new Error(`Invalid skill id: ${id}`);
  return path.join(SKILLS_DIR, `${id}.json`);
}

/**
 * Every skill id present on disk (a skill file's basename, minus `.json`).
 * Read fresh per call, not cached - same reasoning as `loadSkill` below.
 */
export function listSkillIds(): string[] {
  return fs
    .readdirSync(SKILLS_DIR)
    .filter((f) => f.endsWith('.json'))
    .map((f) => f.slice(0, -'.json'.length));
}

/**
 * Loads and validates one skill by id. Read fresh per request rather than
 * cached at startup - matches the reasoning already written at
 * api/src/routes/skills.ts:21-24 for the old single-skill file: a skill
 * file is a few KB, and caching it would mean editing content mid-iteration
 * needs a process restart to take effect.
 */
export function loadSkill(id: string): SkillDefinition {
  const file = skillFilePath(id);
  if (!fs.existsSync(file)) {
    throw new Error(`skill-registry: no skill file for "${id}" (expected ${file})`);
  }
  const skill = JSON.parse(fs.readFileSync(file, 'utf8')) as SkillDefinition;
  return validateSkill(skill);
}
