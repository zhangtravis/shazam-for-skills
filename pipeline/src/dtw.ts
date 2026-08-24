import type { FrameFeatures } from './types';
import type { SkillDefinition } from './skill';

export type FeatureVector = number[];

export interface DtwResult {
  path: Array<[number, number]>;
  costMatrix: number[][];
  totalCost: number;
}

/** Builds the world-space angle-feature series DTW aligns on - per frame, one
 * value per `skill.alignmentSignal` entry, in that declared order (basketball:
 * elbowAngle, kneeAngle, elbowFlare - see docs/PIPELINE.md §9.1 for why these
 * three and why world-space) - dropping undetected frames entirely rather
 * than padding them - DTW's dynamic-programming alignment has no notion of
 * a "missing" frame, only sequence position. No legacy default: unlike
 * `extractFeatureSeries`/`detectPhases`/`computePhaseMetrics`, nothing calls
 * this without a skill today (it has no runtime caller at all yet - see
 * dtw.test.ts), so there is no pre-Task-5 behaviour to preserve. */
export function toDtwFeatureVectors(
  features: (FrameFeatures | null)[],
  skill: Pick<SkillDefinition, 'alignmentSignal'>,
): FeatureVector[] {
  return features
    .filter((f): f is FrameFeatures => f !== null)
    .map((f) => skill.alignmentSignal.map((name) => f.values[name]));
}

function euclidean(a: FeatureVector, b: FeatureVector): number {
  let sum = 0;
  for (let k = 0; k < a.length; k++) {
    const d = a[k] - b[k];
    sum += d * d;
  }
  return Math.sqrt(sum);
}

/**
 * Full dynamic-programming DTW alignment (no banding) - trivial at the
 * sequence lengths involved here (a few hundred frames per clip); only add
 * a banding constraint if clips become an order of magnitude longer.
 *
 * See docs/PIPELINE.md §9 for the full capabilities/limits
 * writeup. Summary: reliable at feature-distinctive moments (release, even
 * cross-camera-angle); NOT reliable during long low-variance stretches
 * (repeated dribbling); and cannot represent "this stretch has no
 * counterpart" - a structurally mismatched pair produces a many-to-one
 * degenerate collapse instead. Use normalized cost (totalCost / path.length)
 * as a trust gate: ~1.0 is well-matched, ~1.4+ signals a structural
 * mismatch - fall back to phase-label matching (diff.ts) above that.
 */
export function dtwAlign(seqA: FeatureVector[], seqB: FeatureVector[]): DtwResult {
  const n = seqA.length;
  const m = seqB.length;
  const D: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(Infinity));
  D[0][0] = 0;

  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const cost = euclidean(seqA[i - 1], seqB[j - 1]);
      D[i][j] = cost + Math.min(D[i - 1][j], D[i][j - 1], D[i - 1][j - 1]);
    }
  }

  let i = n;
  let j = m;
  const path: Array<[number, number]> = [];
  while (i > 0 || j > 0) {
    path.push([i - 1, j - 1]);
    const candidates: Array<[number, number, number]> = [];
    if (i > 0 && j > 0) candidates.push([D[i - 1][j - 1], i - 1, j - 1]);
    if (i > 0) candidates.push([D[i - 1][j], i - 1, j]);
    if (j > 0) candidates.push([D[i][j - 1], i, j - 1]);
    candidates.sort((a, b) => a[0] - b[0]);
    [, i, j] = candidates[0];
  }
  path.reverse();

  return { path, costMatrix: D.slice(1).map((row) => row.slice(1)), totalCost: D[n][m] };
}

/** z-score normalize using combined stats from both sequences, so distances
 * are comparable across differing feature scales (degrees vs. ratios). */
export function zscoreNormalize(matA: FeatureVector[], matB: FeatureVector[]): [FeatureVector[], FeatureVector[]] {
  const dims = matA[0].length;
  const combined = [...matA, ...matB];
  const mean = new Array(dims).fill(0);
  const std = new Array(dims).fill(0);
  for (const row of combined) for (let d = 0; d < dims; d++) mean[d] += row[d] / combined.length;
  for (const row of combined) for (let d = 0; d < dims; d++) std[d] += (row[d] - mean[d]) ** 2 / combined.length;
  for (let d = 0; d < dims; d++) {
    std[d] = Math.sqrt(std[d]);
    if (std[d] === 0) std[d] = 1;
  }
  const normalize = (mat: FeatureVector[]) => mat.map((row) => row.map((v, d) => (v - mean[d]) / std[d]));
  return [normalize(matA), normalize(matB)];
}

/**
 * Empirically calibrated (see docs/PIPELINE.md §9.5): a well-matched pair of
 * sequences (same or different camera angle, same underlying motion)
 * normalizes to roughly 1.0. A structurally mismatched pair (e.g. one
 * sequence has an extra dribble/pause the other lacks entirely) can push
 * this to ~1.4+ - classic DTW has no way to represent "this stretch has no
 * counterpart," so it collapses many frames onto one instead, and the cost
 * of that collapse is what this threshold is calibrated against.
 *
 * This is a real risk with user attempts specifically: unlike curated
 * reference clips, a live attempt can easily contain a different amount of
 * pre/post-shot motion (extra dribbling, hesitation, walking into frame)
 * than whatever it's being aligned against - exactly the case this
 * threshold exists to catch.
 */
export const DTW_TRUST_THRESHOLD = 1.2;

/** totalCost alone isn't comparable across sequence-length pairs - always
 * normalize by path length before judging alignment quality. */
export function normalizedDtwCost(result: Pick<DtwResult, 'totalCost' | 'path'>): number {
  return result.totalCost / result.path.length;
}

/**
 * Whether a DTW alignment should be trusted to refine/cross-check a
 * phase-label correspondence, or discarded in favor of phase-label matching
 * alone (diff.ts's alignAndDiff, which never depends on DTW succeeding).
 * This function only classifies - callers decide what "discard" means
 * (skip a DTW-based cross-check, surface a warning, etc.). See
 * docs/PIPELINE.md §9.5-9.6.
 */
export function isDtwAlignmentTrustworthy(
  result: Pick<DtwResult, 'totalCost' | 'path'>,
  threshold = DTW_TRUST_THRESHOLD,
): boolean {
  return normalizedDtwCost(result) < threshold;
}

/** Given a frame's position in seqA's valid-index list, returns the
 * corresponding seqB position(s) along the path. */
export function nearestPathCorrespondence(path: Array<[number, number]>, iQuery: number): number[] {
  const matches = path.filter(([i]) => i === iQuery).map(([, j]) => j);
  if (matches.length) return matches;
  let nearestI = path[0][0];
  let bestDist = Math.abs(nearestI - iQuery);
  for (const [i] of path) {
    const d = Math.abs(i - iQuery);
    if (d < bestDist) {
      bestDist = d;
      nearestI = i;
    }
  }
  return path.filter(([i]) => i === nearestI).map(([, j]) => j);
}
