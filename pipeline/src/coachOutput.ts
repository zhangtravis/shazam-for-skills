import type { DiffResult, MetricDiff, MetricName, Phase } from './types';

/** Named joints the renderer knows how to circle - see docs/PIPELINE.md §11
 * for why this must reuse the same shooting-side determination as the rest of the pipeline. */
export type Joint = 'elbow' | 'knee' | 'wrist' | 'ankle';

export interface PhaseFeedback {
  feedback: string;
  priorityJoint: Joint | null;
}

export type CoachSource = 'claude' | 'fallback';

/** Shape returned by both the Claude call and the deterministic fallback -
 * the caller (edge function, or eventually on-device) treats them
 * identically except for `source`. See docs/PIPELINE.md §10. */
export interface CoachOutput {
  source: CoachSource;
  perPhaseFeedback: Partial<Record<Phase, PhaseFeedback>>;
  overallFeedback: string;
  drillNames: string[];
  progressNote: string | null;
}

export interface DrillCatalogEntry {
  name: string;
  why: string;
  how: string;
  fixes: MetricName[];
}

const METRIC_TO_JOINT: Record<MetricName, Joint> = {
  elbowAngle: 'elbow',
  stanceWidthRatio: 'ankle',
  kneeBend: 'knee',
  elbowFlare: 'elbow',
  releaseElbowExtension: 'elbow',
  followThroughHold: 'wrist',
};

function metricLabel(name: MetricName): string {
  return name.replace(/([A-Z])/g, ' $1').toLowerCase().trim();
}

function sentenceFor(name: MetricName, d: MetricDiff): string {
  const label = metricLabel(name);
  if (d.inBand) return `Your ${label} (${d.userValue.toFixed(1)}) is within the reference range - good.`;
  const direction = d.deltaFromMean > 0 ? 'higher' : 'lower';
  return `Your ${label} measures ${d.userValue.toFixed(1)}, ${direction} than the reference (${d.referenceMean.toFixed(1)}). Work on closing that gap.`;
}

/**
 * Deterministic, threshold-based feedback - no LLM, no network. Required
 * fallback per docs/PIPELINE.md §10: `/analyze` (or here,
 * the edge function) must never fail outright because of the API. Also
 * directly callable on-device with zero network, if that's ever needed.
 */
export function fallbackFeedback(diffs: DiffResult, drillCatalog: DrillCatalogEntry[]): CoachOutput {
  const byPhase = new Map<Phase, Array<[MetricName, MetricDiff]>>();
  for (const [name, d] of Object.entries(diffs) as [MetricName, MetricDiff][]) {
    const arr = byPhase.get(d.phase) ?? [];
    arr.push([name, d]);
    byPhase.set(d.phase, arr);
  }

  const perPhaseFeedback: Partial<Record<Phase, PhaseFeedback>> = {};
  const flaggedMetrics: MetricName[] = [];

  for (const [phase, entries] of byPhase) {
    const outOfBand = entries.filter(([, d]) => !d.inBand);
    let priorityJoint: Joint | null = null;
    if (outOfBand.length > 0) {
      const [worstName] = outOfBand.reduce((a, b) =>
        Math.abs(b[1].deltaFromMean) > Math.abs(a[1].deltaFromMean) ? b : a
      );
      priorityJoint = METRIC_TO_JOINT[worstName];
      flaggedMetrics.push(worstName);
    }
    const feedback = entries.map(([name, d]) => sentenceFor(name, d)).join(' ');
    perPhaseFeedback[phase] = { feedback, priorityJoint };
  }

  const matchingDrills = drillCatalog.filter((d) => d.fixes.some((m) => flaggedMetrics.includes(m)));
  const chosenDrills = (matchingDrills.length > 0 ? matchingDrills : drillCatalog).slice(0, 3);

  const overallFeedback = flaggedMetrics.length > 0
    ? `Multiple mechanics differ from the reference form this session - focus areas: ${flaggedMetrics.slice(0, 3).map(metricLabel).join(', ')}.`
    : 'Your form matches the reference closely across every measured phase.';

  return {
    source: 'fallback',
    perPhaseFeedback,
    overallFeedback,
    drillNames: chosenDrills.map((d) => d.name),
    progressNote: null,
  };
}
