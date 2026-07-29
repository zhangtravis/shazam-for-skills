import type { ContractMetrics, MetricName, ToleranceBand, ToleranceProfile, DiffResult, Phase } from './types';

/** Aggregates a metric's values across every reference clip for a skill
 * into a tolerance band: mean + [min,max] range, NOT a single clip as
 * ground truth. A skill backed by one clip degrades to a zero-width band
 * (min===max===mean) - handle that gracefully; it will flag essentially any
 * deviation as out-of-band, which is an expected degenerate case, not
 * evidence of a uniformly bad attempt. See docs/PIPELINE.md §7. */
export function aggregateToleranceBand(phase: Phase, values: number[]): ToleranceBand {
  if (values.length === 0) throw new Error('aggregateToleranceBand: no values to aggregate');
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const range: [number, number] = [Math.min(...values), Math.max(...values)];
  return { phase, mean, range, nClips: values.length };
}

/** Builds a full tolerance profile (one band per contract metric) from
 * every reference clip's ContractMetrics for a skill - see
 * `reference_bands` in docs/ARCHITECTURE.md: one row per skill, not one
 * per camera angle. */
export function buildToleranceProfile(clipsMetrics: ContractMetrics[]): ToleranceProfile {
  const names = Object.keys(clipsMetrics[0]) as MetricName[];
  const profile = {} as ToleranceProfile;
  for (const name of names) {
    const phase = clipsMetrics[0][name].phase;
    const values = clipsMetrics.map((m) => m[name].value);
    profile[name] = aggregateToleranceBand(phase, values);
  }
  return profile;
}

export function diffMetric(userValue: number, band: ToleranceBand): {
  phase: Phase; userValue: number; referenceMean: number; referenceRange: [number, number];
  deltaFromMean: number; inBand: boolean;
} {
  const [lo, hi] = band.range;
  return {
    phase: band.phase,
    userValue,
    referenceMean: band.mean,
    referenceRange: band.range,
    deltaFromMean: userValue - band.mean,
    inBand: userValue >= lo && userValue <= hi,
  };
}

/** Required baseline alignment: match phases by label (both sequences use
 * the same phase detector, so this is already valid and sufficient). DTW
 * (dtw.ts) is an optional enhancement layered on top, never a replacement -
 * see docs/PIPELINE.md §8. */
export function alignAndDiff(userMetrics: ContractMetrics, referenceProfile: ToleranceProfile): DiffResult {
  const names = Object.keys(userMetrics) as MetricName[];
  const result = {} as DiffResult;
  for (const name of names) {
    result[name] = diffMetric(userMetrics[name].value, referenceProfile[name]);
  }
  return result;
}
