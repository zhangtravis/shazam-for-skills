import type { MetricDiff } from './api';

// Deliberate duplicate of coach/src/contract.ts's METRIC_INFO, not an
// import - the app has no dependency on `pipeline`/`coach` at all (it talks
// to api/ over HTTP, never touches the math packages directly), and this is
// a small, dependency-free lookup table, not worth adding either as a
// dependency just to reach it. Keep in sync with coach/src/contract.ts if
// the metric labels/units there ever change. Same reasoning the old app's
// lib/metricInfo.ts already used for the same duplication.
export type MetricName = 'elbowAngle' | 'stanceWidthRatio' | 'kneeBend' | 'elbowFlare' | 'releaseElbowExtension' | 'followThroughHold';
export type MetricUnit = 'deg' | 's' | 'ratio';

export const PHASE_ORDER = ['setup', 'dip', 'release', 'followThrough'] as const;

export const METRIC_INFO: Record<MetricName, { label: string; unit: MetricUnit }> = {
  elbowAngle: { label: 'Elbow angle', unit: 'deg' },
  stanceWidthRatio: { label: 'Stance width vs shoulders', unit: 'ratio' },
  kneeBend: { label: 'Knee bend', unit: 'deg' },
  elbowFlare: { label: 'Elbow flare from vertical', unit: 'deg' },
  releaseElbowExtension: { label: 'Elbow extension', unit: 'deg' },
  followThroughHold: { label: 'Follow-through hold', unit: 's' },
};

export const UNIT_SUFFIX: Record<MetricUnit, string> = { deg: '°', s: 's', ratio: '' };

export function roundForUnit(value: number, unit: MetricUnit): number {
  return unit === 'deg' ? Math.round(value) : Math.round(value * 100) / 100;
}

export interface PhaseDiffGroup {
  phase: string;
  diffs: Array<{ name: MetricName; diff: MetricDiff }>;
}

/** Groups a flat diff map by phase, in the fixed phase order every screen
 * uses - mirrors coach/src/contract.ts's groupDiffByPhase. */
export function groupDiffByPhase(diffs: Record<string, MetricDiff>): PhaseDiffGroup[] {
  const groups: PhaseDiffGroup[] = [];
  for (const phase of PHASE_ORDER) {
    const entries = (Object.keys(diffs) as MetricName[])
      .filter((name) => diffs[name]?.phase === phase)
      .map((name) => ({ name, diff: diffs[name] }));
    if (entries.length > 0) groups.push({ phase, diffs: entries });
  }
  return groups;
}
