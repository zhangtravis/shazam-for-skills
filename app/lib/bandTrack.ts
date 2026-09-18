import type { MetricDiff } from './api';

/**
 * Where to draw a metric's reference band, its mean and the athlete's value
 * on a horizontal track, each as a fraction [0,1] of the track's width.
 *
 * Why a picture and not the number: degree metrics deliberately show no
 * number (an athlete does not reason in "132°"), which left them with a bare
 * "Focus here" - no direction, no distance. The track gives both without a
 * number: which side of the band you landed on, and how far past its edge.
 */
export interface BandTrack {
  bandStart: number;
  bandEnd: number;
  mean: number;
  value: number;
}

/** Room either side of whatever is drawn, as a share of the band's width, so
 * the value's dot never sits flush against the track's end. */
const TRACK_MARGIN = 0.25;

export function bandTrack(diff: Pick<MetricDiff, 'userValue' | 'referenceMean' | 'referenceRange'>): BandTrack | null {
  const [lo, hi] = diff.referenceRange;
  const { userValue: value, referenceMean: mean } = diff;
  if (![lo, hi, value, mean].every(Number.isFinite) || hi < lo) return null;
  // A zero-width band (one reference clip) still needs a scale to draw on;
  // the distance to the athlete's value is the only one there is.
  const width = hi - lo || Math.abs(value - lo) || Math.abs(lo) * 0.1 || 1;
  const start = Math.min(lo, value) - width * TRACK_MARGIN;
  const end = Math.max(hi, value) + width * TRACK_MARGIN;
  const at = (x: number) => (x - start) / (end - start);
  return { bandStart: at(lo), bandEnd: at(hi), mean: at(mean), value: at(value) };
}

/** Which side of the band the athlete landed on - read off the band's edges,
 * the same rule the coach uses (coach/src/contract.ts `outOfBandSide`), so
 * the row and the words above it never disagree. */
export function bandSide(diff: MetricDiff): 'above' | 'below' | null {
  if (diff.inBand) return null;
  const [lo, hi] = diff.referenceRange;
  if (diff.userValue > hi) return 'above';
  if (diff.userValue < lo) return 'below';
  return diff.deltaFromMean > 0 ? 'above' : 'below';
}
