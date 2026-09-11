/** A per-frame scalar computed from landmarks, e.g. elbow angle. Phase
 *  strategies run over these, and metrics sample them. */
export interface FrameSignalDecl {
  name: string;
  fn: string;                                  // key into MEASUREMENTS
  params?: Record<string, string | number>;
}

export interface PhaseDecl {
  name: string;
  strategy: string;                            // key into STRATEGIES
  params?: Record<string, string | number>;
}

export interface MetricDecl {
  name: string;
  label: string;
  unit: 'deg' | 's' | 'ratio';
  // Plain-English mechanism: what this measurement being off actually does to
  // the movement. The ONE thing in a coaching response that is not derivable
  // from the numbers, so it is authored here rather than left to the model -
  // see docs/superpowers/specs/2026-09-10-per-phase-coaching-design.md § 3.
  // The coach is given this text and may combine and rephrase it across a
  // phase's flagged metrics; it may not assert a mechanism absent from it.
  // Required, so an unauthored metric fails at load time instead of producing
  // a phase whose explanation is silently missing.
  whyItMatters: string;
  phase: string;                               // must match a PhaseDecl.name
  signal: string;                              // must match a FrameSignalDecl.name
  // Frame-signal name (must match a FrameSignalDecl.name) used to pick the
  // best nearby frame when the phase frame's relevant landmarks are poorly
  // tracked - mirrors metrics.ts's bestVisibleFrameNear(features, phase, key).
  // Absent means "sample the phase frame directly" (e.g. followThroughHold,
  // which reads the release frame straight through followThroughHoldSeconds).
  // CATEGORICALLY INAPPLICABLE to a metric that declares `baselinePhase`
  // below: computePhaseMetrics's baselinePhase branch reads both phase
  // frames directly and never calls bestVisibleFrameNear, so this field
  // would not be merely unused there, it would be a false claim of
  // occlusion-aware frame selection. skill-registry's validateSkill rejects
  // a baselinePhase metric that declares it, rather than silently ignoring
  // it - see task-9-report.md's fix round 1.
  visibility?: string;
  // When set, this metric is a DIFFERENCE between two phases rather than a
  // reading at one: `signal(phase) - signal(baselinePhase)`. Golf's
  // earlyExtension and headSway are both "how far did this landmark move
  // between address and impact", which no single-frame reading can express.
  // A metric that sets this must NOT also set `visibility` (see that field's
  // comment above).
  baselinePhase?: string;
  // A frame-signal name, read at `baselinePhase`, that the difference is
  // divided by - golf uses torsoLengthImage so displacements are in torso
  // lengths and stay comparable across camera distances. Only meaningful
  // alongside `baselinePhase`.
  normalizeBy?: string;
  // For `unit: 's'` only: the phase the duration is measured FROM. Was
  // hardcoded to `phases.release` in metrics.ts, which crashes any skill
  // without a release phase. Basketball declares "release" and is unchanged.
  holdFrom?: string;
  // Which direction counts as "no longer holding". 'above' (default) ends the
  // hold when the signal rises past the margin - correct for basketball's
  // down-positive wristYImage. 'below' ends it when the signal falls, which
  // is what an up-positive height signal needs.
  holdDirection?: 'above' | 'below';
  tolerance: { tolerance: number; ceiling: number; min: number; max?: number };
}

export interface SkillDefinition {
  id: string;
  name: string;
  estimator: 'body';
  referenceView?: 'coronal' | 'sagittal';
  laterality: unknown;                         // LateralityConfig, unchanged by this plan
  frameSignals: FrameSignalDecl[];
  phases: PhaseDecl[];            // RESOLUTION order - later phases may reference earlier ones
  phaseOrder: string[];           // display order - read by coach/src/contract.ts's groupDiffByPhase
                                   // and app/lib/metricInfo.ts's copy, both of which throw on a
                                   // phase this doesn't cover
  metrics: MetricDecl[];
  alignmentSignal: string[];                   // replaces dtw.ts's hardcoded triple
  instructions: string[];
  drillCatalog: unknown[];
  // Optional per-skill validity gates. `armRaiseSignal` names the frame
  // signal carrying wrist height for checkReleaseIsRaise. Basketball
  // declares it; a skill that omits it does not get that gate at all -
  // "we didn't see your shooting arm rise into a release" is basketball
  // semantics, and golf has no release phase to apply it to.
  validity?: { armRaiseSignal?: string };
}
