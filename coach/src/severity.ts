import type { MetricDiff } from 'pipeline';
import type { Severity } from './types';

/**
 * A phase's severity, computed from its own diffs alone.
 *
 * Deliberately NOT asked of the model. The app renders this as a coloured
 * verdict directly above the phase's metric rows, so a model-chosen 'good'
 * on a phase whose rows read "Focus here" would be a card contradicting
 * itself - which is exactly the kind of wrong number in front of an athlete
 * that contract.ts's metricInfoFor already throws rather than tolerate.
 *
 * `'major'` means the worst out-of-band metric sits more than the FULL band
 * width from the reference mean. Note the band's own edge is only half a band
 * width from the mean, so 'major' is roughly twice as far out as merely
 * leaving the band - deliberate, so the label stays rare enough to mean
 * something.
 */
export function severityForPhase(diffs: Array<{ name: string; diff: MetricDiff }>): Severity {
  const outOfBand = diffs.filter(({ diff }) => !diff.inBand);
  if (outOfBand.length === 0) return 'good';

  const worst = outOfBand.reduce((a, b) =>
    Math.abs(b.diff.deltaFromMean) > Math.abs(a.diff.deltaFromMean) ? b : a,
  );
  const [lo, hi] = worst.diff.referenceRange;
  // lo === hi means only ONE reference clip existed for this metric, so the
  // band has no width and every deviation flags. The system prompt already
  // tells the model to treat those gently; a zero-width band would otherwise
  // make every such metric 'major' by arithmetic rather than by judgment.
  if (lo === hi) return 'minor';

  return Math.abs(worst.diff.deltaFromMean) > hi - lo ? 'major' : 'minor';
}
