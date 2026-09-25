// What makes a stored reference row stale, as two pure comparisons.
//
// Extracted from reanalyzeReferences.ts so they can be unit-tested without the
// database call that script's `main()` makes on import - the same split
// hostedAcceptance.ts uses for its own pure helpers.
import type { Phases } from 'pipeline';

/** Phase names whose recomputed index differs from the stored one. */
export function changedPhases(recomputed: Phases, stored: Phases | null): string[] {
  if (!stored) return Object.keys(recomputed);
  const s = stored as unknown as Record<string, number>;
  const r = recomputed as unknown as Record<string, number>;
  return [...new Set([...Object.keys(s), ...Object.keys(r)])].filter((name) => s[name] !== r[name]).map((name) => `${name} ${s[name]}->${r[name]}`);
}

/** Recomputed values that round-trip identically are equal; this only exists
 * so a float that survived JSON with a last-bit difference does not look like
 * a change and rewrite every row on every run. */
const METRIC_EPSILON = 1e-9;

/**
 * Metric names that appear, disappear, or move - the SECOND reason a row is
 * stale, and for a long time an invisible one.
 *
 * `rebuild-band` takes each clip's metrics from the stored `features` column
 * (see reanalyzeReferences.ts's header). Declaring a new metric in
 * content/skills/<id>.json therefore changed nothing on its own: the phases
 * still re-derived identically, reanalyzeReferences called the row unchanged
 * and skipped it, and the rebuilt band silently came back without the new
 * metric. Found on 2026-09-17 adding `elbowAngleAtTop` / `followThroughHeight`
 * to tennis, where all 39 rows reported "unchanged" while none of them carried
 * the new numbers.
 */
export function changedMetrics(recomputed: Record<string, unknown>, stored: unknown): string[] {
  const before = (stored ?? {}) as Record<string, { value?: number } | undefined>;
  const after = recomputed as Record<string, { value?: number } | undefined>;
  const names = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
  const changes: string[] = [];
  for (const name of names) {
    const had = before[name];
    const has = after[name];
    if (had === undefined) changes.push(`+${name}`);
    else if (has === undefined) changes.push(`-${name}`);
    else if (!Number.isFinite(had?.value) || !Number.isFinite(has?.value) || Math.abs(had.value! - has.value!) > METRIC_EPSILON) {
      changes.push(`${name} ${had?.value?.toFixed(2)}->${has?.value?.toFixed(2)}`);
    }
  }
  return changes;
}

/** Both calibrating values and phase timestamps must match before release. */
export function referenceChanges(
  recomputed: { phases: Phases; metrics: Record<string, unknown> },
  stored: { key_frames: Phases | null; features: unknown },
): string[] {
  return [
    ...changedPhases(recomputed.phases, stored.key_frames),
    ...changedMetrics(recomputed.metrics, stored.features),
  ];
}
