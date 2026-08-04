import type {
  WorldLandmark, Landmark, ContractMetrics, Phase, ToleranceBand, MetricToleranceProfile, BandConfidence,
} from '../src/types';
import type { LateralityConfig } from '../src/laterality';
import * as L from '../src/landmarks';

/** The real skill config (content/skills.json's `laterality` block) -
 * duplicated here rather than imported so pipeline/ stays free of a
 * filesystem read (CLAUDE.md: "pipeline/ stays pure"). Keep in sync by
 * hand; a mismatch would only affect test fidelity, not production. */
export const BASKETBALL_LATERALITY_CONFIG: LateralityConfig = {
  model: 'dominant_limb',
  limbSet: 'arms',
  signal: 'excursion',
  landmark: 'wrist',
};

/** 33-point world-space array, all zeros by default - override specific
 * landmark indices for a test (e.g. `{ [L.RIGHT_ELBOW]: [0.1, -0.3, 0] }`). */
export function makeWorldLandmarks(overrides: Partial<Record<number, WorldLandmark>> = {}): WorldLandmark[] {
  const arr: WorldLandmark[] = Array.from({ length: 33 }, () => [0, 0, 0]);
  for (const [idx, pt] of Object.entries(overrides)) arr[Number(idx)] = pt;
  return arr;
}

/** 33-point image-space array, all zeros/full-visibility by default. */
export function makeImageLandmarks(overrides: Partial<Record<number, Landmark>> = {}): Landmark[] {
  const arr: Landmark[] = Array.from({ length: 33 }, () => [0, 0, 0, 1]);
  for (const [idx, pt] of Object.entries(overrides)) arr[Number(idx)] = pt;
  return arr;
}

export function makeToleranceBand(
  phase: Phase,
  mean: number,
  range: [number, number],
  nClips = 2,
  confidence: BandConfidence = 'ok',
): ToleranceBand {
  return { phase, mean, range, nClips, confidence };
}

/** Mirrors content/skills.json's `metricTolerances` exactly. Duplicated
 * rather than read from disk so pipeline's tests stay filesystem-free. */
export const TEST_TOLERANCES: MetricToleranceProfile = {
  elbowAngle: { tolerance: 10, ceiling: 25, min: 0, max: 180 },
  stanceWidthRatio: { tolerance: 0.15, ceiling: 0.35, min: 0 },
  kneeBend: { tolerance: 10, ceiling: 25, min: 0, max: 180 },
  elbowFlare: { tolerance: 5, ceiling: 12, min: 0, max: 180 },
  releaseElbowExtension: { tolerance: 8, ceiling: 20, min: 0, max: 180 },
  followThroughHold: { tolerance: 0.15, ceiling: 0.35, min: 0 },
};

export function makeContractMetrics(overrides: Partial<Record<keyof ContractMetrics, number>> = {}): ContractMetrics {
  return {
    elbowAngle: { phase: 'setup', value: overrides.elbowAngle ?? 100 },
    stanceWidthRatio: { phase: 'setup', value: overrides.stanceWidthRatio ?? 1.0 },
    kneeBend: { phase: 'dip', value: overrides.kneeBend ?? 150 },
    elbowFlare: { phase: 'release', value: overrides.elbowFlare ?? 10 },
    releaseElbowExtension: { phase: 'release', value: overrides.releaseElbowExtension ?? 160 },
    followThroughHold: { phase: 'followThrough', value: overrides.followThroughHold ?? 0.3 },
  };
}
