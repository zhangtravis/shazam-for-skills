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

/** Per-metric band-width bounds, declared per skill in
 * content/skills.json's `metricTolerances` and passed in as a parameter -
 * pipeline/ never reads it from disk. `tolerance` is the MINIMUM band
 * half-width ("a difference smaller than this is not worth coaching"), which
 * is also what a single-clip band falls back to. `ceiling` is the maximum,
 * which bounds how far disagreeing clips can widen the band. `min`/`max` clamp
 * the resulting RANGE to physically possible values (a follow-through hold
 * cannot be negative), producing an asymmetric band near a boundary. */
export interface MetricTolerance {
  tolerance: number;
  ceiling: number;
  min?: number;
  max?: number;
}

export type MetricToleranceProfile = Record<MetricName, MetricTolerance>;

/** 'low' means the band is not to be trusted - either the reference clips
 * disagree past `ceiling`, or there are too few of them to estimate a spread.
 * Informational only: it is stored and displayed, and deliberately does NOT
 * gate coaching (MVP decision, see the design doc). */
export type BandConfidence = 'ok' | 'low';

export interface ToleranceBand {
  phase: Phase;
  mean: number;
  range: [number, number];
  nClips: number;
  confidence: BandConfidence;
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
