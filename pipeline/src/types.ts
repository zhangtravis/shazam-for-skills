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

/** One frame's worth of per-signal scalars, keyed by a skill's declared
 * `frameSignals[].name` (see skill.ts) - e.g. `values.elbowAngle`,
 * `values.armVisibility`. Replaces a fixed set of named fields (elbowAngle,
 * kneeAngle, ... armVisibility, legVisibility, stanceVisibility) now that
 * WHICH signals exist is a per-skill declaration rather than a basketball-
 * shaped constant - see docs/decisions on the skill-registry refactor (#11).
 * Every reader of a specific signal goes through this bag rather than a
 * named property; "detected" only means the model found *a* pose in this
 * frame - it says nothing about whether the SPECIFIC joints a given metric
 * needs were confidently tracked, which is why metrics.ts's
 * `bestVisibleFrameNear` searches nearby frames using a visibility signal
 * from this same bag. */
export interface FrameFeatures {
  frameIdx: number;
  timestampMs: number;
  values: Record<string, number>;
}

/** Now a skill-declared name (`PhaseDecl.name`, e.g. "setup"/"dip"/"release"/
 * "followThrough" for basketball), not a fixed union - a future skill can
 * declare different phase names entirely. */
export type Phase = string;
export type Phases = Record<Phase, number>;

export interface MetricValue {
  phase: Phase;
  value: number;
}

/** A skill's computed metrics, keyed by `MetricDecl.name` (see skill.ts).
 * Replaces a fixed six-key interface now that WHICH metrics exist is a
 * per-skill declaration. */
export type Metrics = Record<string, MetricValue>;
/** @deprecated basketball-shaped alias kept until every consumer migrates -
 * see task-5-brief.md. Structurally identical to `Metrics`; kept as a
 * separate name only so existing imports (`coach`, `supabase-client`,
 * `reference-bands`, `scripts`) keep resolving without a rename across every
 * workspace in this one task. */
export type ContractMetrics = Metrics;

/** Now a skill-declared metric name (`MetricDecl.name`), not a fixed union -
 * see the `ContractMetrics` note above. */
export type MetricName = string;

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
