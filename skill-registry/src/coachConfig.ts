import type { MetricDecl, SkillDefinition } from 'pipeline';

/** One drill in a skill's catalog, as `coach` needs it. Concrete (not
 * `SkillDefinition['drillCatalog']`'s `unknown[]`) so `CoachSkillConfig` is
 * structurally assignable to `coach`'s own `SkillConfig` with no cast at the
 * call site - see this file's `toCoachSkillConfig` doc comment. Field names
 * match `content/skills/*.json`'s `drillCatalog[]` exactly (no adapter
 * needed at the boundary) and `coach/src/types.ts`'s `DrillSpec`. */
export interface CoachDrillSpec {
  name: string;
  why: string;
  how: string;
  fixes: string[];
  side?: 'above' | 'below';
}

/** The coach's view of a skill. Structurally identical to `coach`'s own
 * SkillConfig, declared here rather than imported so `skill-registry` does
 * not depend on `coach` (nothing else in this package does, and the
 * dependency would only exist for a type). */
export interface CoachSkillConfig {
  id: string;
  name: string;
  instructions: string[];
  drills: CoachDrillSpec[];
  phaseOrder: string[];
  metrics: Array<{ name: string; label: string; unit: 'deg' | 's' | 'ratio'; whyItMatters: string; directions?: MetricDecl['directions'] }>;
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
 *
 * The narrowing cast from `SkillDefinition['drillCatalog']` (`unknown[]`,
 * pipeline/src/skill.ts - pipeline stays untyped here on purpose, it has no
 * reason to know coach's shape) to `CoachDrillSpec[]` happens ONCE, right
 * here, instead of at each of the three call sites as `as SkillConfig`. That
 * distinction is the whole point: a bad cast here is one place to audit, and
 * every caller gets a `CoachSkillConfig` that is structurally assignable to
 * `coach`'s `SkillConfig` with no assertion of its own - so a future
 * required field added to `SkillConfig` produces a real compile error at
 * every call site instead of silently disappearing behind `as SkillConfig`.
 */
export function toCoachSkillConfig(entry: SkillDefinition): CoachSkillConfig {
  return {
    id: entry.id,
    name: entry.name,
    instructions: entry.instructions,
    drills: entry.drillCatalog as CoachDrillSpec[],
    phaseOrder: entry.phaseOrder,
    metrics: entry.metrics.map((m) => ({ name: m.name, label: m.label, unit: m.unit, whyItMatters: m.whyItMatters, ...(m.directions ? { directions: m.directions } : {}) })),
  };
}
