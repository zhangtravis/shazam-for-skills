import type { FrameSignalDecl, MetricDecl, PhaseDecl, SkillDefinition } from './skill';
import type { LateralityConfig, LateralityModel, LateralitySignal } from './laterality';
import { MEASUREMENTS } from './measurements';
import { STRATEGIES } from './strategies';

/** The slice of a skill `analyzeAttempt` measures with - what
 * `GET /v1/skills/:id/content` serves the app as `definition`. */
export type AnalysisDefinition = Pick<SkillDefinition, 'frameSignals' | 'phases' | 'metrics' | 'validity'>;

type ValidityConfig = NonNullable<SkillDefinition['validity']>;

/** Provenance notes basketball's laterality block carries (asserted by
 * test/lateralityDeclarations.test.ts). No analysis code reads them, so an
 * app that doesn't know them loses nothing. */
type LateralityAnnotationKey = 'validatedAgainstFixtures' | 'worstMarginRatio';

// Typed as `Record<keyof T, true>` so the compiler forces every key of the
// type to be listed: adding a field to FrameSignalDecl and forgetting it here
// is a typecheck error, not a guard that blocks every skill using the field.
const FRAME_SIGNAL_KEYS: Record<keyof FrameSignalDecl, true> = { name: true, fn: true, params: true };
const PHASE_KEYS: Record<keyof PhaseDecl, true> = { name: true, strategy: true, params: true };
const METRIC_KEYS: Record<keyof MetricDecl, true> = {
  name: true, label: true, unit: true, whyItMatters: true, directions: true, phase: true, signal: true, visibility: true,
  baselinePhase: true, measurableWhen: true, normalizeBy: true, holdFrom: true, holdDirection: true, sampleRadiusSeconds: true, tolerance: true,
};
const VALIDITY_KEYS: Record<keyof ValidityConfig, true> = { armRaiseSignal: true, orderedPhases: true, facingCamera: true };
const LATERALITY_KEYS: Record<keyof LateralityConfig | LateralityAnnotationKey, true> = {
  model: true, limbSet: true, signal: true, landmark: true, signals: true, minMarginRatio: true,
  validatedAgainstFixtures: true, worstMarginRatio: true,
};
const LATERALITY_MODELS: Record<LateralityModel, true> = {
  dominant_limb: true, bilateral_symmetric: true, stance_handedness: true,
};
const LATERALITY_SIGNALS: Record<LateralitySignal, true> = {
  peak_height: true, excursion: true, angular_velocity: true, wrist_bend: true,
};

function unknownKeys(value: object, known: Record<string, true>, label: string): string[] {
  return Object.keys(value).filter((key) => !(key in known)).map((key) => `${label} key "${key}"`);
}

/**
 * Everything in a skill definition that THIS build of pipeline cannot
 * analyze: measurement functions, phase strategies, and laterality
 * models/signals it has no implementation for, plus keys it would silently
 * ignore. Empty means compatible.
 *
 * Why it exists: the app runs `analyzeAttempt` on-device (ADR 0015) with the
 * pipeline compiled into its build, but receives the skill definition from
 * the API, which is redeployed independently. On 2026-09-15 the API began
 * serving tennis skills that name `wristHeightAboveHipsTorso` to TestFlight
 * builds that predate it, and every tennis upload died after a full
 * extraction with "unknown measurement function". The app calls this first
 * and asks the user to update instead.
 *
 * Unlike skill-registry's `validateSkill` this does not judge whether the
 * skill is well-formed, only whether this pipeline knows every piece of
 * vocabulary it uses. Not caught: a new `params` key read by an existing
 * strategy or measurement, since params are untyped by design.
 */
export function findUnsupportedSkillFeatures(definition: AnalysisDefinition, laterality: LateralityConfig): string[] {
  const problems: string[] = [];
  for (const signal of definition.frameSignals) {
    const label = `frameSignals["${signal.name}"]`;
    if (!(signal.fn in MEASUREMENTS)) problems.push(`${label}.fn "${signal.fn}"`);
    problems.push(...unknownKeys(signal, FRAME_SIGNAL_KEYS, label));
  }
  for (const phase of definition.phases) {
    const label = `phases["${phase.name}"]`;
    if (!(phase.strategy in STRATEGIES)) problems.push(`${label}.strategy "${phase.strategy}"`);
    problems.push(...unknownKeys(phase, PHASE_KEYS, label));
  }
  for (const metric of definition.metrics) {
    problems.push(...unknownKeys(metric, METRIC_KEYS, `metrics["${metric.name}"]`));
  }
  if (definition.validity !== undefined) {
    problems.push(...unknownKeys(definition.validity, VALIDITY_KEYS, 'validity'));
  }
  problems.push(...findUnsupportedLaterality(laterality));
  return problems;
}

function findUnsupportedLaterality(laterality: LateralityConfig | undefined): string[] {
  if (laterality === undefined || laterality === null) return ['laterality (missing)'];
  const problems: string[] = [];
  if (!(laterality.model in LATERALITY_MODELS)) problems.push(`laterality.model "${laterality.model}"`);
  if (!(laterality.signal in LATERALITY_SIGNALS)) problems.push(`laterality.signal "${laterality.signal}"`);
  for (const signal of laterality.signals ?? []) {
    if (!(signal in LATERALITY_SIGNALS)) problems.push(`laterality.signals "${signal}"`);
  }
  problems.push(...unknownKeys(laterality, LATERALITY_KEYS, 'laterality'));
  return problems;
}
