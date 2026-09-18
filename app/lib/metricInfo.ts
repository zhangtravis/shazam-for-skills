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
  /** Body-terms name for each side of the band ("Straighter arm"), when the
   * skill authors one. Absent on skills that don't - the row then says
   * "Above the range" / "Below the range". */
  directions?: { above: { label: string }; below: { label: string } };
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
 * declares.
 *
 * Throws on a phase the diff names but `phaseOrder` does not declare -
 * matches coach/src/contract.ts's `groupDiffByPhase` (own message, since
 * this is `app/`'s own guard against holding a diff from a mismatched
 * skill, not an import - `app/` must not import `coach` for values). A
 * phase order that does not cover the diff means the diff and the skill
 * content served for it do not match; silently dropping the mismatched
 * entries would render an incomplete card with no indication anything was
 * wrong, which is exactly the bug this branch exists to delete.
 *
 * Callers MUST NOT call this with an empty `phaseOrder` to mean "still
 * loading" - `skillContent` being null (not yet fetched) is a different
 * condition from "loaded, and doesn't cover this diff," and only the first
 * one should render nothing instead of throwing. See
 * AttemptComparisonCard.tsx's call site, which gates on `skillContent`
 * itself rather than on `phaseOrder.length`. */
export function groupDiffByPhase(
  diffs: Record<string, MetricDiff>,
  phaseOrder: string[],
): PhaseDiffGroup[] {
  const known = new Set(phaseOrder);
  for (const name of Object.keys(diffs)) {
    const phase = diffs[name]!.phase;
    if (!known.has(phase)) {
      throw new Error(
        `groupDiffByPhase: diff contains phase "${phase}", which is not in this skill's ` +
          `phaseOrder [${phaseOrder.join(', ')}]. The diff and the served skill content do not match.`,
      );
    }
  }
  const groups: PhaseDiffGroup[] = [];
  for (const phase of phaseOrder) {
    const entries = Object.keys(diffs)
      .filter((name) => diffs[name]?.phase === phase)
      .map((name) => ({ name, diff: diffs[name]! }));
    if (entries.length > 0) groups.push({ phase, diffs: entries });
  }
  return groups;
}
