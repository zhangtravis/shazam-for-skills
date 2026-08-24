import type {
  WorldLandmark, Landmark, ContractMetrics, Phase, ToleranceBand, MetricToleranceProfile, BandConfidence,
  FrameLandmarks, Side,
} from '../src/types';
import type { LateralityConfig } from '../src/laterality';
import * as L from '../src/landmarks';
import realClipRight from './fixtures/real-clip-free-throw-right.json';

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

/** One real frame's `world` array (frame 0, detected) lifted verbatim from
 * `fixtures/real-clip-free-throw-right.json` - not synthetic, per CLAUDE.md's
 * "a real-clip assertion beats a synthetic one" (synthetic zeros/identity
 * vectors can't catch a bug that only shows up on noisy real coordinates). */
export const REAL_WORLD_FRAME: WorldLandmark[] = [
  [0.2691524028778076, -0.5314984321594238, -0.10932564735412598],
  [0.2657547891139984, -0.5773252248764038, -0.10127615928649902],
  [0.26618507504463196, -0.5776047706604004, -0.10079383850097656],
  [0.2661660611629486, -0.5783913135528564, -0.10055303573608398],
  [0.26558688282966614, -0.5711981058120728, -0.13460230827331543],
  [0.2664438486099243, -0.5719794034957886, -0.13524341583251953],
  [0.26652151346206665, -0.5733963251113892, -0.13452625274658203],
  [0.16841155290603638, -0.6315019726753235, -0.03366804122924805],
  [0.16291238367557526, -0.6097748875617981, -0.19833993911743164],
  [0.22351160645484924, -0.5344482064247131, -0.08195018768310547],
  [0.22149589657783508, -0.5276837944984436, -0.12809133529663086],
  [0.07598458975553513, -0.47665607929229736, 0.07276317477226257],
  [0.046454332768917084, -0.46654975414276123, -0.24722743034362793],
  [0.01149158924818039, -0.23434460163116455, 0.1269850730895996],
  [0.06984231621026993, -0.21497130393981934, -0.25189468264579773],
  [0.15499120950698853, -0.06395994126796722, 0.08705782890319824],
  [0.25520673394203186, -0.09530966728925705, -0.19689929485321045],
  [0.1820564568042755, -0.0008971020579338074, 0.0848996639251709],
  [0.3061789870262146, -0.047738783061504364, -0.2139878273010254],
  [0.21539896726608276, -0.0018518082797527313, 0.06605768203735352],
  [0.3301410377025604, -0.08338198065757751, -0.2170240879058838],
  [0.17152337729930878, -0.050274573266506195, 0.07612919807434082],
  [0.27513250708580017, -0.10040254145860672, -0.19582772254943848],
  [0.022251732647418976, -0.0037414035759866238, 0.10516500473022461],
  [-0.022369587793946266, 0.0031206803396344185, -0.10364508628845215],
  [-0.03728613629937172, 0.3954765200614929, 0.2006772756576538],
  [0.006187789142131805, 0.39573878049850464, -0.024838387966156006],
  [-0.012645214796066284, 0.7518114447593689, 0.31634092330932617],
  [0.0048116594552993774, 0.7599524259567261, 0.05183696746826172],
  [0.00028477609157562256, 0.7982363104820251, 0.3201484680175781],
  [0.006450429558753967, 0.8055828213691711, 0.05216407775878906],
  [0.13148927688598633, 0.8247056007385254, 0.29003334045410156],
  [0.12225411832332611, 0.8346450328826904, -0.02153158187866211],
];

/**
 * One WHOLE real clip - `fixtures/real-clip-free-throw-right.json` - for tests
 * that need a full series rather than the single frame REAL_WORLD_FRAME gives
 * (phase strategies only mean anything over a whole motion).
 *
 * FPS and side are the values keyEvents.test.ts's regression anchor uses for
 * this same clip: 24fps, and `right` is what `resolveLaterality` returns for it
 * (asserted there, so a drift in laterality fails loudly in that test rather
 * than silently changing what these fixtures mean).
 */
export const REAL_CLIP_FRAMES = realClipRight as unknown as FrameLandmarks[];
export const REAL_CLIP_FPS = 24;
export const REAL_CLIP_SIDE: Side = 'right';

/**
 * Ruling R3: `ContractMetrics` is now `Record<string, MetricValue>` (types.ts),
 * so `keyof ContractMetrics` widens to `string` and stops catching a
 * misspelled metric name in `overrides` below. Pinning the six basketball
 * metric names here explicitly keeps that typo protection - a name not in
 * this list is now a compile error again, same as it was against the old
 * six-key interface.
 */
const CONTRACT_METRIC_NAMES = [
  'elbowAngle', 'stanceWidthRatio', 'kneeBend', 'elbowFlare', 'releaseElbowExtension', 'followThroughHold',
] as const;
type ContractMetricName = (typeof CONTRACT_METRIC_NAMES)[number];

export function makeContractMetrics(overrides: Partial<Record<ContractMetricName, number>> = {}): ContractMetrics {
  return {
    elbowAngle: { phase: 'setup', value: overrides.elbowAngle ?? 100 },
    stanceWidthRatio: { phase: 'setup', value: overrides.stanceWidthRatio ?? 1.0 },
    kneeBend: { phase: 'dip', value: overrides.kneeBend ?? 150 },
    elbowFlare: { phase: 'release', value: overrides.elbowFlare ?? 10 },
    releaseElbowExtension: { phase: 'release', value: overrides.releaseElbowExtension ?? 160 },
    followThroughHold: { phase: 'followThrough', value: overrides.followThroughHold ?? 0.3 },
  };
}
