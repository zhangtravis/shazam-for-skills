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

/** What being on one side of a metric's reference band means for the body,
 * authored per metric because the number alone never says it: a HIGHER elbow
 * angle is a straighter arm, a higher follow-through is a hand finishing
 * higher. See `MetricDecl.directions`. */
export interface MetricDirection {
  /** Two or three words naming this side in body terms, e.g. "Straighter arm".
   * Shown to the athlete on the metric row and given to the coach. */
  label: string;
  /** The mechanism for THIS side only. Optional: when absent the coach falls
   * back to the metric's two-sided `whyItMatters`. */
  whyItMatters?: string;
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
  // Optional, per-side copy. Exists because a one-sided `whyItMatters` ("an
  // elbow still bent at contact...") was handed to the coach for an athlete
  // who was out of band on the OTHER side - arm straighter than the range -
  // and the coaching told them to straighten it further. Coaching and display
  // metadata only: never read by analysis, and stripped from the served
  // analysis `definition` so apps whose pipeline predates it still load the
  // skill (see skillCompatibility.ts and api/src/routes/skills.ts).
  directions?: { above: MetricDirection; below: MetricDirection };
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
  // When set, the metric is OMITTED (not scored, not coached) unless
  // `signal` read at `phase` is at least `min` - for a measurement only the
  // right camera angle can see. Golf's posture metrics are image-plane
  // readings that need a side-on view: filmed from behind, a golfer's
  // forward bend is in depth and reads 0-4 degrees at address (IMG_9729/
  // 9730/9735, 2026-09-14) against 18-28 from the side - and MediaPipe's own
  // 3D estimate reads the same 2-3 degrees from behind, so no measurement
  // recovers it. A wrong number coached as a fault is worse than no number.
  measurableWhen?: { phase: string; signal: string; min: number };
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
  // Read the metric as the MEDIAN of its signal over every well-tracked frame
  // within this many seconds either side of the phase frame, instead of the
  // one frame. Seconds, not frames, so slow motion covers the same moment.
  // For single-frame readings that motion blur makes noisy: on phone
  // forehands the elbow angle at contact jumps 30-45 degrees between frames
  // 33ms apart (148, 105, 126 on IMG_1015), which no arm does.
  sampleRadiusSeconds?: number;
  tolerance: { tolerance: number; ceiling: number; min: number; max?: number };
}

export interface SkillDefinition {
  id: string;
  name: string;
  estimator: 'body';
  referenceView?: 'coronal' | 'sagittal';
  /** `video_clips.label` of the ONE reference clip the app shows beside the
   * athlete's own stills. Without it the API falls back to the oldest
   * reference row, which is arbitrary: tennis-forehand's oldest is filmed
   * from behind - footage the pipeline rejects when a user submits it - so
   * every comparison paired a front-view attempt with a back-view coach.
   * The band still pools every reference clip; this only decides which clip
   * is DISPLAYED, and it is a reviewed content choice, not a data accident. */
  displayReferenceLabel?: string;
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
  // `orderedPhases`, when set, rejects an attempt whose listed phases don't
  // land on strictly increasing frames (checkPhaseOrder, validity.ts) - golf
  // needs it for clips that start mid-swing; basketball must not have it,
  // its setup and dip may coincide. `facingCamera: true` rejects a clip
  // filmed from behind the player (checkFacingCamera) - tennis, where the
  // racket arm is hidden by the body at contact from that side.
  validity?: { armRaiseSignal?: string; orderedPhases?: string[]; facingCamera?: boolean };
  /** Objects the GPU tracking server follows alongside the body. `name` is the
   * key the pipeline reads the object's track by; `prompt` is the plain-text
   * description the object tracker is given. Server metadata, not part of the
   * analysis `definition` served to the app. Absent means track none. */
  tracking?: { objects: Array<{ name: string; prompt: string }> };
}
