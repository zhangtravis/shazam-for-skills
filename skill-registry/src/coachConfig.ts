import type { SkillDefinition } from 'pipeline';

/** The coach's view of a skill. Structurally identical to `coach`'s own
 * SkillConfig, declared here rather than imported so `skill-registry` does
 * not depend on `coach` (nothing else in this package does, and the
 * dependency would only exist for a type). */
export interface CoachSkillConfig {
  id: string;
  name: string;
  instructions: string[];
  drills: SkillDefinition['drillCatalog'];
  phaseOrder: string[];
  metrics: Array<{ name: string; label: string; unit: 'deg' | 's' | 'ratio' }>;
}

/**
 * Builds the coach's SkillConfig from a loaded skill.
 *
 * Exists because THREE call sites previously rebuilt this shape by hand -
 * workers/src/coachWorker.ts, devtools/review/server.ts and
 * scripts/analyzeAttempt.ts - each with a comment noting it was a
 * deliberate duplicate of the others. That is exactly the shape that
 * produces "one caller forgot the new field" bugs, and this plan adds two
 * new fields. One converter, three callers.
 */
export function toCoachSkillConfig(entry: SkillDefinition): CoachSkillConfig {
  return {
    id: entry.id,
    name: entry.name,
    instructions: entry.instructions,
    drills: entry.drillCatalog,
    phaseOrder: entry.phaseOrder,
    metrics: entry.metrics.map((m) => ({ name: m.name, label: m.label, unit: m.unit })),
  };
}
