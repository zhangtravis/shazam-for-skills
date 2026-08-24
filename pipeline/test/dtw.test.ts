import { describe, expect, it } from 'vitest';
import {
  dtwAlign,
  zscoreNormalize,
  nearestPathCorrespondence,
  normalizedDtwCost,
  isDtwAlignmentTrustworthy,
  toDtwFeatureVectors,
  DTW_TRUST_THRESHOLD,
} from '../src/dtw';
import type { FrameFeatures } from '../src/types';

const ALIGNMENT_SKILL = { alignmentSignal: ['elbowAngle', 'kneeAngle', 'elbowFlare'] };

function makeFeatures(overrides: Partial<Record<string, number>> = {}): FrameFeatures {
  return {
    frameIdx: 0,
    timestampMs: 0,
    values: {
      elbowAngle: 90,
      kneeAngle: 150,
      elbowFlare: 10,
      stanceWidthRatio: 1,
      wristYImage: 0.5,
      armVisibility: 1,
      legVisibility: 1,
      stanceVisibility: 1,
      ...overrides,
    },
  };
}

describe('toDtwFeatureVectors', () => {
  it('drops undetected (null) frames entirely rather than padding them', () => {
    const features = [makeFeatures({ elbowAngle: 91 }), null, makeFeatures({ elbowAngle: 92 })];
    expect(toDtwFeatureVectors(features, ALIGNMENT_SKILL)).toEqual([
      [91, 150, 10],
      [92, 150, 10],
    ]);
  });

  it('extracts exactly [elbowAngle, kneeAngle, elbowFlare] in that order, discarding other feature fields', () => {
    const features = [makeFeatures({ elbowAngle: 100, kneeAngle: 160, elbowFlare: 20, stanceWidthRatio: 99, wristYImage: 99 })];
    expect(toDtwFeatureVectors(features, ALIGNMENT_SKILL)).toEqual([[100, 160, 20]]);
  });

  it('returns an empty array when every frame is undetected', () => {
    expect(toDtwFeatureVectors([null, null], ALIGNMENT_SKILL)).toEqual([]);
  });
});

describe('dtwAlign', () => {
  it('aligns an identical sequence to itself with ~zero cost', () => {
    const seq = [[0, 0], [1, 1], [2, 2], [3, 3], [4, 4]];
    const { totalCost, path } = dtwAlign(seq, seq);
    expect(totalCost).toBeCloseTo(0, 6);
    // identical sequences should align on the diagonal
    expect(path).toEqual([[0, 0], [1, 1], [2, 2], [3, 3], [4, 4]]);
  });

  it('still anchors the endpoints when one sequence is a stretched (slower) version of the other', () => {
    const fast = [[0], [1], [2], [3], [4]];
    // same shape, twice as long - a warped/slower version of the same motion
    const slow = [[0], [0.5], [1], [1.5], [2], [2.5], [3], [3.5], [4]];
    const { path } = dtwAlign(fast, slow);
    expect(path[0]).toEqual([0, 0]);
    expect(path[path.length - 1]).toEqual([4, 8]);
    // path must be monotonic in both indices (classic DTW constraint)
    for (let k = 1; k < path.length; k++) {
      expect(path[k][0]).toBeGreaterThanOrEqual(path[k - 1][0]);
      expect(path[k][1]).toBeGreaterThanOrEqual(path[k - 1][1]);
    }
  });

  it('produces a normalized cost near the documented ~1.0 baseline for two independently-noisy-but-matched sequences', () => {
    // two sequences following the same underlying shape with small,
    // independent per-frame noise - simulates "well-matched" real data
    // without needing real landmarks.
    const n = 50;
    const shape = (t: number) => [Math.sin(t / 5) * 10, Math.cos(t / 7) * 5];
    let seed = 1;
    const noise = () => {
      seed = (seed * 9301 + 49297) % 233280;
      return (seed / 233280 - 0.5) * 0.3;
    };
    const seqA = Array.from({ length: n }, (_, t) => shape(t).map((v) => v + noise()));
    const seqB = Array.from({ length: n }, (_, t) => shape(t).map((v) => v + noise()));
    const [normA, normB] = zscoreNormalize(seqA, seqB);
    const result = dtwAlign(normA, normB);
    const cost = normalizedDtwCost(result);
    expect(cost).toBeLessThan(DTW_TRUST_THRESHOLD);
    expect(isDtwAlignmentTrustworthy(result)).toBe(true);
  });

  it('flags a structurally mismatched pair (extra unrelated segment) as untrustworthy or at least visibly elevated', () => {
    const n = 40;
    const shape = (t: number) => [Math.sin(t / 5) * 10];
    const seqA = Array.from({ length: n }, (_, t) => shape(t));
    // seqB has the same shape PLUS an unrelated extra excursion spliced in
    // the middle - a stand-in for "extra dribbling the reference doesn't have"
    const extra = Array.from({ length: 20 }, (_, t) => [Math.sin(t) * 40]);
    const seqB = [...Array.from({ length: n / 2 }, (_, t) => shape(t)), ...extra, ...Array.from({ length: n / 2 }, (_, t) => shape(t + n / 2))];
    const [normA, normB] = zscoreNormalize(seqA, seqB);
    const mismatched = dtwAlign(normA, normB);
    const matched = dtwAlign(...zscoreNormalize(seqA, seqA.map((v) => v.slice())));

    // the mismatched pair must score worse than the clean self-match -
    // the trust gate is only useful if it actually discriminates
    expect(normalizedDtwCost(mismatched)).toBeGreaterThan(normalizedDtwCost(matched));
  });
});

describe('zscoreNormalize', () => {
  it('does not produce NaN when a dimension is constant across both sequences', () => {
    const seqA = [[1, 5], [2, 5], [3, 5]];
    const seqB = [[1, 5], [2, 5]];
    const [normA, normB] = zscoreNormalize(seqA, seqB);
    for (const row of [...normA, ...normB]) {
      for (const v of row) expect(Number.isNaN(v)).toBe(false);
    }
  });
});

describe('nearestPathCorrespondence', () => {
  it('returns the direct match for a query index that appears in the path', () => {
    const path: Array<[number, number]> = [[0, 0], [1, 1], [1, 2], [2, 3]];
    expect(nearestPathCorrespondence(path, 1)).toEqual([1, 2]);
  });
});
