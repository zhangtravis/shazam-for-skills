import type { MetricDiff } from './api';

// Formatting helpers only. The metric table that used to live here was a
// hand-synced duplicate of coach/src/contract.ts's METRIC_INFO, and drifting
// copies of a table keyed by skill-specific metric names is exactly why a
// newly ingested skill rendered nothing. Labels, units and phase order now
// arrive from GET /v1/skills/:id/content - the app still has no dependency
// on pipeline/coach/skill-registry, it just reads what api/ serves.

export type MetricUnit = 'deg' | 's' | 'ratio';

export interface MetricInfo {
  name: string;
  label: string;
  unit: MetricUnit;
}

/** Throws rather than defaulting: a metric the skill did not declare means
 * this screen is holding another skill's diff, and a placeholder label would
 * put a wrong number in front of an athlete. */
export function metricInfoFor(metrics: MetricInfo[], name: string): MetricInfo {
  const info = metrics.find((m) => m.name === name);
  if (!info) {
    throw new Error(`metricInfoFor: metric "${name}" was not served by this skill's content`);
  }
  return info;
}

export const UNIT_SUFFIX: Record<MetricUnit, string> = { deg: '°', s: 's', ratio: '' };

export function roundForUnit(value: number, unit: MetricUnit): number {
  return unit === 'deg' ? Math.round(value) : Math.round(value * 100) / 100;
}

export interface PhaseDiffGroup {
  phase: string;
  diffs: Array<{ name: string; diff: MetricDiff }>;
}

/** Groups a flat diff map by phase, in the order the skill's content
 * declares - mirrors coach/src/contract.ts's groupDiffByPhase. */
export function groupDiffByPhase(
  diffs: Record<string, MetricDiff>,
  phaseOrder: string[],
): PhaseDiffGroup[] {
  const groups: PhaseDiffGroup[] = [];
  for (const phase of phaseOrder) {
    const entries = Object.keys(diffs)
      .filter((name) => diffs[name]?.phase === phase)
      .map((name) => ({ name, diff: diffs[name]! }));
    if (entries.length > 0) groups.push({ phase, diffs: entries });
  }
  return groups;
}
