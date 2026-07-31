import type { DiffResult, MetricDiff, MetricName, Phase } from 'pipeline';
import type { Joint } from './types';

export const PHASE_ORDER: Phase[] = ['setup', 'dip', 'release', 'followThrough'];

/** Side-agnostic joints the coach may anchor a flaw callout to - see
 * `types.ts`'s `Joint`. Kept here (not re-derived from `Joint` via
 * `Object.keys`) since a JSON Schema enum needs a plain string array, not a
 * type. */
export const JOINTS: Joint[] = ['elbow', 'wrist', 'shoulder', 'knee', 'hip', 'ankle'];

/**
 * Metric metadata (label, unit) is basketball-specific and hardcoded here
 * today, matching the six `ContractMetrics` `pipeline/src/types.ts` still
 * declares as a fixed union. When the pipeline's metric system becomes
 * skill-declarative (see docs/ARCHITECTURE.md's multi-sport generalization
 * notes), this table's source becomes the skill's own config instead of a
 * TypeScript literal - the shape below (label + unit per metric name) is
 * already what that config needs to provide, so callers depending on this
 * export won't need to change, only where it's populated from.
 */
export const METRIC_INFO: Record<MetricName, { label: string; unit: 'deg' | 's' | 'ratio' }> = {
  elbowAngle: { label: 'Elbow angle', unit: 'deg' },
  stanceWidthRatio: { label: 'Stance width vs shoulders', unit: 'ratio' },
  kneeBend: { label: 'Knee bend', unit: 'deg' },
  elbowFlare: { label: 'Elbow flare from vertical', unit: 'deg' },
  releaseElbowExtension: { label: 'Elbow extension', unit: 'deg' },
  followThroughHold: { label: 'Follow-through hold', unit: 's' },
};

/** Degrees render as whole numbers in coaching text; ratios and seconds
 * keep two decimals. */
export function roundForUnit(value: number, unit: 'deg' | 's' | 'ratio'): number {
  return unit === 'deg' ? Math.round(value) : Math.round(value * 100) / 100;
}

export interface PhaseDiffGroup {
  phase: Phase;
  diffs: Array<{ name: MetricName; diff: MetricDiff }>;
}

/** Regroups the metric-keyed DiffResult into phase order. Phases with no
 * metrics (possible for a future skill) are simply absent. */
export function groupDiffByPhase(diff: DiffResult): PhaseDiffGroup[] {
  const groups: PhaseDiffGroup[] = [];
  for (const phase of PHASE_ORDER) {
    const diffs = (Object.keys(diff) as MetricName[])
      .filter((name) => diff[name].phase === phase)
      .map((name) => ({ name, diff: diff[name] }));
    if (diffs.length > 0) {
      groups.push({ phase, diffs });
    }
  }
  return groups;
}
