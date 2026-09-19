import type { DiffResult, MetricName, Phase } from 'pipeline';

/** Named joints the renderer knows how to circle a flaw callout at - see
 * `scripts/renderAnnotatedFrame.ts`'s `JOINT_TO_LANDMARKS`. Wider than the
 * four joints basketball's six metrics touch (adds shoulder/hip) since a
 * future skill's priority joint won't be limited to what one sport needs -
 * see docs/ARCHITECTURE.md's multi-sport generalization notes. */
export type Joint = 'elbow' | 'wrist' | 'shoulder' | 'knee' | 'hip' | 'ankle';

/** One drill in a skill's catalog. `fixes` names the pipeline metrics the
 * drill addresses - used by the deterministic fallback to pick relevant
 * drills without a model call, and matches `content/skills.json`'s
 * `drillCatalog[].fixes` field name exactly (no adapter needed at the
 * boundary). */
export interface DrillSpec {
  name: string;
  why: string;
  how: string;
  fixes: MetricName[];
  /** Which side of the band this drill corrects. Absent means either side.
   * A drill that straightens a bent arm must not be handed to an athlete
   * whose arm is already straighter than the range. */
  side?: 'above' | 'below';
}

/** A metric's display metadata, read from the skill file's `metrics[]`.
 * Replaces contract.ts's hardcoded METRIC_INFO table, whose own comment
 * anticipated exactly this move. */
export interface MetricInfo {
  name: string;
  label: string;
  unit: 'deg' | 's' | 'ratio';
  /** Authored mechanism copy from the skill file - see MetricDecl.whyItMatters
   * (pipeline/src/skill.ts). The coach grounds `PhaseFeedback.whyItMatters` in
   * this; the deterministic fallback quotes it verbatim. */
  whyItMatters: string;
  /** Per-side label and mechanism - see MetricDecl.directions
   * (pipeline/src/skill.ts). Optional: a metric without it is coached from
   * `whyItMatters` alone, which must then read correctly for both sides. */
  directions?: {
    above: { label: string; whyItMatters?: string };
    below: { label: string; whyItMatters?: string };
  };
}

/** The per-skill content the coach needs, loaded by the caller from
 * content/skills.json (this package does no file I/O). */
export interface SkillConfig {
  id: string;
  name: string;
  instructions: string[];
  drills: DrillSpec[];
  /** Display order for phases, from the skill file's `phaseOrder`. Was a
   * basketball literal in contract.ts. */
  phaseOrder: string[];
  /** Label and unit per metric, from the skill file's `metrics[]`. */
  metrics: MetricInfo[];
}

/** How far out of band a phase is, derived from the diff and never taken
 * from the model - see severity.ts. Drives the verdict chip's colour and the
 * flaw callout's colour. */
export type Severity = 'good' | 'minor' | 'major';

export interface PhaseFeedback {
  /** Derived from the diff by severityForPhase, never from the model - see
   * severity.ts for why. */
  severity: Severity;
  /** One short verdict line, e.g. "Hips thrusting toward the ball". */
  headline: string;
  /** What the measurements show. Present on EVERY phase: on a clean one this
   * is the reinforcing line ("all three landed inside the reference range"),
   * which is why it is not nullable alongside the two below. */
  observation: string;
  /** Mechanism, grounded in the skill file's authored MetricDecl.whyItMatters.
   * Null on a clean phase - there is nothing to explain. */
  whyItMatters: string | null;
  /** What the fix should feel like. Null on a clean phase - nothing to fix. */
  correction: string | null;
  /** The part of THIS phase that is worth repeating, named specifically.
   * Present only on a clean phase (severity 'good'): a phase with a real flaw
   * spends its words on the flaw. Absent - not null - on every coach_output
   * row written before this field existed, which the app must render
   * identically to null. See bandFit.ts for how "worth repeating" is chosen. */
  keepDoing?: string | null;
  /** The in-band metric riding closest to its band edge, framed as the next
   * thing to work on. Null when this phase has no second rankable metric to
   * point at, and absent on pre-existing rows exactly like `keepDoing`. */
  workOnNext?: string | null;
  /** At most CUE_MAX_WORDS words: the one thing to feel on the next rep in
   * this phase (the correction, compressed; or workOnNext on a clean phase).
   * Null when over budget or nothing to cue. Absent on rows written before
   * 2026-09-19; the app derives one from correction/workOnNext then. */
  cue?: string | null;
  /** Side-agnostic joint the feedback centers on - rendering resolves
   * left/right via the clip's own laterality resolution. Null on a clean
   * phase, and always null on fallback output (see fallback.ts). */
  priorityJoint: Joint | null;
  /** LEGACY. Every coach_output row written before 2026-09-10 carries this
   * and none of the fields above; nothing writes it any more. The app renders
   * it only when `observation` is absent. Do not remove while such rows can
   * still appear in a history list. */
  feedback?: string;
}

/** `'stub'` is a DEVELOPMENT-ONLY source: canned coaching served without an
 * API call, so an attempt can be run end to end for free (see
 * GenerateFeedbackOptions.stub). Deliberately its own value rather than
 * reusing `'fallback'` - conflating "I chose not to call Claude" with "the
 * Claude call failed" would hide a real outage behind a dev switch, and both
 * are persisted into attempt_evaluations.coach_output where the difference
 * is the only way to tell later which one produced a given row. */
export type CoachSource = 'claude' | 'fallback' | 'stub';

/** Shape returned by both the Claude call and the deterministic fallback -
 * the caller treats them identically except for `source`. Persisted as
 * `attempt_evaluations.coach_output` (see supabase-client's
 * `AttemptEvaluationRow`). */
export interface CoachOutput {
  source: CoachSource;
  perPhaseFeedback: Partial<Record<Phase, PhaseFeedback>>;
  overallFeedback: string;
  drillNames: string[];
  /** 1-2 sentences tying the picked drills to the specific flaws just
   * described - "why these, why now", not a restatement of the catalog's own
   * why/how text (which stays static per drill). Null whenever drillNames is
   * empty; absent on any coach_output row written before this field existed,
   * which the app must treat identically to null. */
  drillRationale: string | null;
  progressNote: string | null;
}

// ---- Client injection ----
// Minimal structural view of the Anthropic SDK client so tests can inject a
// fake. The real `new Anthropic()` instance satisfies this shape.

export interface CoachClientResponse {
  stop_reason: string | null;
  content: Array<{ type: string; name?: string; input?: unknown }>;
}

export interface CoachClient {
  messages: {
    create(params: any, options?: { signal?: AbortSignal }): Promise<CoachClientResponse>; // eslint-disable-line @typescript-eslint/no-explicit-any
  };
}

export interface GenerateFeedbackOptions {
  diff: DiffResult;
  skill: SkillConfig;
  /** focus_areas from the user's previous session for this skill; empty or
   * absent on a first session (forces progressNote to null). */
  priorFlaws?: string[] | null;
  client?: CoachClient;
  model?: string;
  apiKey?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** DEVELOPMENT ONLY. Serves canned coaching from `createStubCoachClient()`
   * instead of calling Claude - no API call, no cost, same code path. The
   * stub answers through the real client interface rather than
   * short-circuiting `generateFeedback`, so the tool schema, drill-name
   * validation and priorityJoint handling all still run against it; only the
   * network hop is replaced. Output carries `source: 'stub'`.
   * Ignored when `client` is supplied (an injected client wins - that is the
   * test seam, and a test that passes its own fake must get that fake). */
  stub?: boolean;
}
