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
  phase: string;                               // must match a PhaseDecl.name
  signal: string;                              // must match a FrameSignalDecl.name
  // Frame-signal name (must match a FrameSignalDecl.name) used to pick the
  // best nearby frame when the phase frame's relevant landmarks are poorly
  // tracked - mirrors metrics.ts's bestVisibleFrameNear(features, phase, key).
  // Absent means "sample the phase frame directly" (e.g. followThroughHold,
  // which reads the release frame straight through followThroughHoldSeconds).
  visibility?: string;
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
  phaseOrder: string[];           // display order, e.g. for coach/src/contract.ts's PHASE_ORDER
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
