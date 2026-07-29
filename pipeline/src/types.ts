// Image-space landmark: normalized [0,1] x, y, plus relative z and visibility.
// Use ONLY for placing rendered overlays - never for angle/distance math.
export type Landmark = [number, number, number, number];

// World-space landmark: metric (meters), roughly hip-centered. Use for every
// angle/distance computation - camera-distance-invariant, unlike image-space.
// NOTE: y-down, same convention as image-space (smaller/negative y = higher
// up physically). Verify this against a known frame in any new runtime
// before trusting an "up" reference vector - see angles.ts.
export type WorldLandmark = [number, number, number];

export type Side = 'left' | 'right';

export interface FrameLandmarks {
  frameIdx: number;
  timestampMs: number;
  detected: boolean;
  image?: Landmark[];
  world?: WorldLandmark[];
}

export interface FrameFeatures {
  frameIdx: number;
  timestampMs: number;
  elbowAngle: number;
  kneeAngle: number;
  elbowFlare: number;
  stanceWidthRatio: number;
  wristYImage: number;
  // Per-metric-group visibility confidence (min visibility among the
  // specific landmarks that metric group depends on, image-space
  // visibility used as a proxy since world-space landmarks carry no
  // visibility of their own). "detected" only means the model found *a*
  // pose in this frame - it says nothing about whether the SPECIFIC joints
  // a given metric needs were confidently tracked. User footage (occlusion,
  // motion blur at release, poor lighting) makes this gap matter far more
  // than it did on curated reference clips. See metrics.ts.
  armVisibility: number;
  legVisibility: number;
  stanceVisibility: number;
}

export type Phase = 'setup' | 'dip' | 'release' | 'followThrough';
export type Phases = Record<Phase, number>;

export interface MetricValue {
  phase: Phase;
  value: number;
}

export interface ContractMetrics {
  elbowAngle: MetricValue;
  stanceWidthRatio: MetricValue;
  kneeBend: MetricValue;
  elbowFlare: MetricValue;
  releaseElbowExtension: MetricValue;
  followThroughHold: MetricValue;
}

export type MetricName = keyof ContractMetrics;

export interface ToleranceBand {
  phase: Phase;
  mean: number;
  range: [number, number];
  nClips: number;
}

export type ToleranceProfile = Record<MetricName, ToleranceBand>;

export interface MetricDiff {
  phase: Phase;
  userValue: number;
  referenceMean: number;
  referenceRange: [number, number];
  deltaFromMean: number;
  inBand: boolean;
}

export type DiffResult = Record<MetricName, MetricDiff>;

/**
 * The reconciled trio every persisted pipeline run - reference clip OR user
 * attempt - must store identically, so a renderer never needs a
 * side/fps/phases-shaped special case per source. Both write paths
 * (server/scripts/extract_reference_poses.js for `reference_poses.key_frames`,
 * server/scripts/analyze_and_persist.js for `attempt_results.coach_output`)
 * embed exactly these three keys. Deliberately excludes metrics/angles: those
 * are re-derived client-side from the stored `FrameLandmarks[]` via
 * `extractFeatureSeries` - computing them once here and again in the
 * renderer would let the two drift; storing them only in one place (the raw
 * landmarks) and always deriving via the same shared function is what keeps
 * reference and user math identical. See docs/ARCHITECTURE.md "Reconciled
 * pipeline output" and docs/PIPELINE.md §13.
 */
export interface PoseSummary {
  side: Side;
  fps: number;
  phases: Phases;
}
