import type { MetricDiff } from 'pipeline';

/**
 * How tightly an in-band metric matched the reference.
 *
 * `inBand` alone is binary: a rep sitting on the band's edge and one on the
 * reference mean render identically ("In range" in the app's MetricRow), so a
 * clean attempt has nothing left to say. This grades the space INSIDE the
 * band, which is what turns "nothing is wrong" into "here is what to keep and
 * here is what moves next".
 *
 * `'unknown'` is not a fourth degree of tightness - it means the question has
 * no answer for this metric (out of band, or a band with no width on the side
 * the athlete is on) and it must be left out of any ranking.
 */
export type BandFit = 'locked' | 'comfortable' | 'edge' | 'unknown';

/** Below this share of the distance to the edge, a metric reads as repeatable
 * rather than merely acceptable. Conventional, like diff.ts's SD_MULTIPLIER:
 * fitting it properly needs coach-labelled clips. */
const LOCKED_MAX_RATIO = 0.35;
/** At or above this, the metric is close enough to the edge to be the thing
 * that leaves the band first when the athlete tires or swings harder. */
const EDGE_MIN_RATIO = 0.75;

/**
 * How far this metric sits from the reference mean, as a share of the
 * distance from the mean to the band edge the athlete is on. 0 is dead on the
 * mean, 1 is exactly on the edge. Null when unanswerable.
 *
 * Measured toward the athlete's own side deliberately. A band is
 * `mean +/- halfWidth` and then clamped to the metric's physical min/max
 * (pipeline/src/diff.ts), so it is NOT always symmetric around its mean -
 * dividing by half the total width would call the same delta tight on one
 * side and loose on the other.
 */
export function bandFitRatio(diff: MetricDiff): number | null {
  if (!diff.inBand) return null;
  const [lo, hi] = diff.referenceRange;
  if (lo === hi) return null; // one reference clip: no spread to sit inside
  if (diff.deltaFromMean === 0) return 0;

  const distanceToEdge = diff.deltaFromMean > 0 ? hi - diff.referenceMean : diff.referenceMean - lo;
  // Zero or negative means the clamp collapsed the athlete's side of the band
  // onto the mean, so a delta in that direction cannot be inside it. The row
  // contradicts itself; rank nothing on it.
  if (distanceToEdge <= 0) return null;

  return Math.min(Math.abs(diff.deltaFromMean) / distanceToEdge, 1);
}

/** The ratio above, bucketed into the words the coach and the fallback use. */
export function bandFit(diff: MetricDiff): BandFit {
  const ratio = bandFitRatio(diff);
  if (ratio === null) return 'unknown';
  if (ratio < LOCKED_MAX_RATIO) return 'locked';
  if (ratio < EDGE_MIN_RATIO) return 'comfortable';
  return 'edge';
}

export interface RankedFit {
  name: string;
  diff: MetricDiff;
  ratio: number;
  fit: BandFit;
}

/**
 * A phase's in-band metrics ordered tightest first, so the caller can take
 * the head as what to keep and the tail as what to work on next. Metrics with
 * no usable ratio are dropped, not sorted to one end - an unrankable metric
 * named as "your tightest" would be a guess presented as a measurement.
 */
export interface CleanPhasePlan {
  /** The metric to praise, or null when there is nothing rankable to praise. */
  keepDoing: RankedFit | null;
  /** The metric to point at as the next thing, or null when singling one out
   * would invent a weakness. */
  workOnNext: RankedFit | null;
}

/**
 * Which metric of a clean phase belongs in "keep doing" and which in "work on
 * next" - decided by arithmetic, then handed to both the model and the
 * deterministic fallback so they cannot disagree about it.
 *
 * Same argument severity.ts makes for computing severity rather than asking
 * for it: the model writing the line should not also be choosing which metric
 * the line is about, because the app's own ordering is what the athlete sees
 * reflected in the metric rows underneath.
 */
export function planCleanPhase(diffs: Array<{ name: string; diff: MetricDiff }>): CleanPhasePlan {
  const ranked = rankInBandByFit(diffs);
  const tightest = ranked[0];
  if (!tightest) return { keepDoing: null, workOnNext: null };
  const loosest = ranked[ranked.length - 1]!;

  // One metric still says something - which half it lands in is its own fit.
  // Tennis's `contact` is exactly this, and when it rides the edge that IS
  // the next thing to work on.
  if (loosest === tightest) {
    return tightest.fit === 'edge'
      ? { keepDoing: null, workOnNext: tightest }
      : { keepDoing: tightest, workOnNext: null };
  }

  // Everything locked in: naming the marginally looser of two tight metrics
  // invents a weakness.
  if (loosest.fit === 'locked') return { keepDoing: tightest, workOnNext: null };

  return { keepDoing: tightest, workOnNext: loosest };
}

export function rankInBandByFit(diffs: Array<{ name: string; diff: MetricDiff }>): RankedFit[] {
  return diffs
    .map(({ name, diff }) => ({ name, diff, ratio: bandFitRatio(diff) }))
    .filter((r): r is RankedFit & { ratio: number } => r.ratio !== null)
    .map((r) => ({ ...r, fit: bandFit(r.diff) }))
    .sort((a, b) => a.ratio - b.ratio);
}
