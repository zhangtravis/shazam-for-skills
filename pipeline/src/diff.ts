import type {
  ContractMetrics, MetricName, MetricTolerance, MetricToleranceProfile,
  ToleranceBand, ToleranceProfile, DiffResult, Phase, BandConfidence,
} from './types';

/** How many standard deviations of reference-clip disagreement the band
 * spans. 1.0 covers ~68% of a normal population - chosen because at n=3 the
 * old raw min/max landed near +/-1 SD, so this keeps existing bands roughly
 * where they were rather than silently widening every one. Conventional, not
 * derived: fitting it needs coach-labelled clips (see the design doc's
 * calibration experiment). */
const SD_MULTIPLIER = 1.0;

/** Below this, spread carries no information: one clip has none at all, and
 * two give a single degree of freedom. Distinct from `RebuildResult.belowFloor`
 * (default 5), which describes a whole REBUILD rather than one band. */
const MIN_CLIPS_FOR_CONFIDENCE = 3;

/** Sample standard deviation (n-1 denominator). Short-circuits below two
 * values because n-1 would be 0 there: the division is 0/0, which is NaN, not
 * 0 - and a NaN would sail through `clamp` and poison the band silently. */
function sampleStandardDeviation(values: number[], mean: number): number {
  if (values.length < 2) return 0;
  const sumSquares = values.reduce((acc, v) => acc + (v - mean) ** 2, 0);
  return Math.sqrt(sumSquares / (values.length - 1));
}

/** Aggregates a metric's values across every reference clip into a band:
 * `mean +/- clamp(K * sampleSD, tolerance, ceiling)`, then clamped to the
 * metric's physically possible range.
 *
 * Replaces a raw [min, max] range. Min/max is an extremum statistic -
 * monotonically non-decreasing in sample size - so it collapsed to zero width
 * at one clip (flagging everything) and widened without limit as clips were
 * added (flagging nothing). There was no n at which it was calibrated. See
 * docs/PIPELINE.md section 7. */
export function aggregateToleranceBand(
  phase: Phase,
  values: number[],
  tolerance: MetricTolerance,
): ToleranceBand {
  if (values.length === 0) throw new Error('aggregateToleranceBand: no values to aggregate');
  if (tolerance.tolerance > tolerance.ceiling) {
    throw new Error(
      `aggregateToleranceBand: tolerance (${tolerance.tolerance}) exceeds ceiling ` +
        `(${tolerance.ceiling}) - clamp would return the wrong bound. Fix this metric's ` +
        'tolerance block in content/skills/basketball-free-throw.json\'s metrics[].',
    );
  }

  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const scaledSpread = SD_MULTIPLIER * sampleStandardDeviation(values, mean);
  const halfWidth = Math.min(Math.max(scaledSpread, tolerance.tolerance), tolerance.ceiling);

  let low = mean - halfWidth;
  let high = mean + halfWidth;
  if (tolerance.min !== undefined) low = Math.max(low, tolerance.min);
  if (tolerance.max !== undefined) high = Math.min(high, tolerance.max);

  const confidence: BandConfidence =
    scaledSpread > tolerance.ceiling || values.length < MIN_CLIPS_FOR_CONFIDENCE ? 'low' : 'ok';

  return { phase, mean, range: [low, high], nClips: values.length, confidence };
}

/** Builds a full tolerance profile (one band per contract metric) from every
 * reference clip's ContractMetrics for a skill - see `reference_bands` in
 * docs/ARCHITECTURE.md: one row per skill, not one per camera angle. */
export function buildToleranceProfile(
  clipsMetrics: ContractMetrics[],
  tolerances: MetricToleranceProfile,
): ToleranceProfile {
  // Union across clips, not the first clip's keys: a metric with
  // `measurableWhen` (skill.ts) can be absent from a clip filmed from an
  // angle that can't see it, and that clip must simply not vote on it.
  const names = [...new Set(clipsMetrics.flatMap((m) => Object.keys(m)))] as MetricName[];
  const profile = {} as ToleranceProfile;
  for (const name of names) {
    const present = clipsMetrics.filter((m) => m[name] !== undefined);
    const phase = present[0]![name].phase;
    const values = present.map((m) => m[name].value);
    profile[name] = aggregateToleranceBand(phase, values, tolerances[name]);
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
