import type { DiffResult, MetricDiff, MetricName, Phase } from 'pipeline';
import type { Joint, MetricInfo, SkillConfig } from './types';

/** Side-agnostic joints the coach may anchor a flaw callout to - see
 * `types.ts`'s `Joint`. Kept here (not re-derived from `Joint` via
 * `Object.keys`) since a JSON Schema enum needs a plain string array, not a
 * type. */
export const JOINTS: Joint[] = ['elbow', 'wrist', 'shoulder', 'knee', 'hip', 'ankle'];

/** Label and unit for one metric, off the skill's own declaration.
 *
 * Throws rather than returning a default: a metric the skill does not
 * declare means the caller is holding a diff from a different skill, and a
 * placeholder label would put a wrong number in front of an athlete. */
export function metricInfoFor(skill: SkillConfig, name: string): MetricInfo {
  const info = skill.metrics.find((m) => m.name === name);
  if (!info) {
    throw new Error(
      `metricInfoFor: metric "${name}" is not declared by skill "${skill.id}". ` +
        `Declared metrics: ${skill.metrics.map((m) => m.name).join(', ')}.`,
    );
  }
  return info;
}

/** Degrees render as whole numbers in coaching text; ratios and seconds
 * keep two decimals. */
export function roundForUnit(value: number, unit: 'deg' | 's' | 'ratio'): number {
  return unit === 'deg' ? Math.round(value) : Math.round(value * 100) / 100;
}

export interface PhaseDiffGroup {
  phase: Phase;
  diffs: Array<{ name: MetricName; diff: MetricDiff }>;
}

/**
 * Regroups the metric-keyed DiffResult into the skill's declared phase
 * order.
 *
 * Throws on a phase the skill does not declare. The previous version
 * filtered against a hardcoded basketball PHASE_ORDER and silently omitted
 * anything else - which is precisely how an ingested golf attempt produced
 * empty `perPhaseFeedback` with no error at all. A phase order that does not
 * cover the diff is a mismatched skill, not an empty result.
 */
export function groupDiffByPhase(diff: DiffResult, phaseOrder: string[]): PhaseDiffGroup[] {
  const known = new Set(phaseOrder);
  for (const name of Object.keys(diff)) {
    const phase = diff[name]!.phase;
    if (!known.has(phase)) {
      throw new Error(
        `groupDiffByPhase: diff contains phase "${phase}", which is not in the skill's ` +
          `phaseOrder [${phaseOrder.join(', ')}]. The diff and the skill do not match.`,
      );
    }
  }
  const groups: PhaseDiffGroup[] = [];
  for (const phase of phaseOrder) {
    const diffs = Object.keys(diff)
      .filter((name) => diff[name]!.phase === phase)
      .map((name) => ({ name, diff: diff[name]! }));
    if (diffs.length > 0) groups.push({ phase, diffs });
  }
  return groups;
}
