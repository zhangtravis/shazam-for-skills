import Anthropic from '@anthropic-ai/sdk';
import { drillTargetsMiss, groupDiffByPhase } from './contract';
import type { PhaseDiffGroup } from './contract';
import { applyFieldBudget, cueWithinBudget, requiredProse } from './budgets';
import { fallbackCoaching } from './fallback';
import { createStubCoachClient } from './stubClient';
import { buildSystemPrompt, buildUserPayload } from './prompt';
import { buildCoachTool } from './schema';
import { severityForPhase } from './severity';
import type {
  CoachClient,
  CoachOutput,
  GenerateFeedbackOptions,
  PhaseFeedback,
  SkillConfig,
} from './types';
import type { Phase } from 'pipeline';

export * from './types';
export { groupDiffByPhase, metricInfoFor, JOINTS } from './contract';
export { fallbackCoaching } from './fallback';
export { createStubCoachClient } from './stubClient';
export { buildSystemPrompt } from './prompt';
export { severityForPhase } from './severity';
export { classifyClip, MAX_CLASSIFY_IMAGES, type ClipClassification, type ClipMovement, type ClassifyClipOptions } from './classify';

// claude-sonnet-5 rejects a non-default `temperature` with a 400 (see
// CLAUDE.md § Stack facts) - determinism comes from the strict tool schema +
// forced tool_choice instead. Do not add temperature.
const DEFAULT_MODEL = 'claude-sonnet-5';

// max_tokens caps thinking + output together on Sonnet 5 (adaptive thinking
// is on by default); 8000 leaves headroom without needing streaming.
const MAX_TOKENS = 8000;

/** Turns a pipeline DiffResult into structured coaching via one Claude call.
 * Falls back to deterministic threshold feedback on any API failure or
 * safety refusal — callers render both identically (fallback just carries
 * no priorityJoint, so no flaw callouts render). */
export async function generateFeedback(opts: GenerateFeedbackOptions): Promise<CoachOutput> {
  const grouped = groupDiffByPhase(opts.diff, opts.skill.phaseOrder);
  const priorFlaws = opts.priorFlaws && opts.priorFlaws.length > 0 ? opts.priorFlaws : null;

  // DEVELOPMENT ONLY (opts.stub): swap the client, not the code path - see
  // stubClient.ts. `parseResult` stamps `source: 'claude'` because it cannot
  // tell who answered, so the override happens here, where it is known.
  // Deliberately OUTSIDE the try/catch below: a stub that throws is a bug in
  // the stub, and degrading it to threshold coaching would present that bug
  // as ordinary fallback output. There is no network here to be tolerant of.
  if (opts.stub && !opts.client) {
    const stubbed = await requestCoaching(grouped, { ...opts, client: createStubCoachClient() }, priorFlaws);
    return { ...stubbed, source: 'stub' };
  }

  try {
    return await requestCoaching(grouped, opts, priorFlaws);
  } catch (err) {
    // Deliberate broad catch: the contract mandates degrading to fallback on
    // any coach-call failure. Loudly logged, never silent.
    console.error('[coach] Claude call failed; using deterministic fallback:', err);
    return fallbackCoaching(grouped, opts.skill);
  }
}

async function requestCoaching(
  grouped: PhaseDiffGroup[],
  opts: GenerateFeedbackOptions,
  priorFlaws: string[] | null,
): Promise<CoachOutput> {
  const client: CoachClient = opts.client ?? new Anthropic({ apiKey: opts.apiKey, timeout: opts.timeoutMs ?? 45_000, maxRetries: 0 });
  const tool = buildCoachTool(
    grouped.map((g) => g.phase),
    opts.skill.drills.map((d) => d.name),
  );

  const response = await client.messages.create({
    model: opts.model ?? DEFAULT_MODEL,
    max_tokens: MAX_TOKENS,
    system: buildSystemPrompt(opts.skill),
    messages: [
      {
        role: 'user',
        content: JSON.stringify(buildUserPayload(grouped, opts.skill, priorFlaws), null, 2),
      },
    ],
    tools: [tool],
    tool_choice: { type: 'tool', name: 'submit_coaching' },
  }, { signal: opts.signal });

  // Sonnet 5's safety classifiers return HTTP 200 with stop_reason "refusal";
  // treat it like any other failure and degrade to the fallback path.
  if (response.stop_reason === 'refusal') {
    throw new Error('coach call declined by safety classifiers (stop_reason: refusal)');
  }

  const block = response.content.find((b) => b.type === 'tool_use' && b.name === 'submit_coaching');
  if (!block || typeof block.input !== 'object' || block.input === null) {
    throw new Error(`no submit_coaching tool_use block in response (stop_reason: ${response.stop_reason})`);
  }
  return parseResult(block.input as Record<string, unknown>, opts.skill, priorFlaws, grouped);
}

/** Validates the (schema-guaranteed) tool input into the CoachOutput shape. */
function parseResult(
  input: Record<string, unknown>,
  skill: SkillConfig,
  priorFlaws: string[] | null,
  grouped: PhaseDiffGroup[],
): CoachOutput {
  const rawPhases = input.phases as Array<{
    phase: Phase; headline: string; observation: string;
    whyItMatters: string | null; correction: string | null;
    keepDoing: string | null; workOnNext: string | null; priorityJoint: string | null;
    cue: string | null;
  }>;
  if (!Array.isArray(rawPhases)) {
    throw new Error('coach tool input missing phases array');
  }
  // A skill with an empty drill catalog gets no `drillNames` property in the
  // tool schema at all (see buildCoachTool), so a well-behaved model returns
  // no such key - absent is correct here, not a malformed result. Any OTHER
  // non-array value still is malformed, so only `undefined` is tolerated.
  const rawDrillNames = input.drillNames === undefined ? [] : (input.drillNames as string[]);
  if (!Array.isArray(rawDrillNames)) {
    throw new Error('coach tool input drillNames is not an array');
  }

  const diffsByPhase = new Map(grouped.map((g) => [g.phase, g.diffs]));
  const perPhaseFeedback: Partial<Record<Phase, PhaseFeedback>> = {};
  for (const p of rawPhases) {
    const severity = severityForPhase(diffsByPhase.get(p.phase) ?? []);
    // A clean phase has nothing to explain and nothing to correct, whatever
    // the model returned - and its callout circle must not be drawn either.
    const clean = severity === 'good';
    if (!clean && (p.whyItMatters === null || p.correction === null)) {
      // Warned, not thrown: throwing here degrades an otherwise-good response
      // to deterministic threshold text over one missing paragraph, which is
      // worse output for the athlete than a block rendering two beats.
      console.warn(
        `[coach] phase "${p.phase}" is out of band but returned a null ` +
          `${p.whyItMatters === null ? 'whyItMatters' : 'correction'} - rendering without it`,
      );
    }
    perPhaseFeedback[p.phase] = {
      severity,
      // headline and observation are non-nullable (PhaseFeedback), so unlike
      // every other field below they cannot simply go null when they break
      // the word budget or the no-numbers rule - see requiredProse.
      headline: requiredProse(p.headline, 'headline', p.phase),
      observation: requiredProse(p.observation, 'observation', p.phase),
      whyItMatters: clean ? null : applyFieldBudget(p.whyItMatters, 'whyItMatters', p.phase),
      correction: clean ? null : applyFieldBudget(p.correction, 'correction', p.phase),
      // The mirror of the two above, and forced the same way: a "keep doing"
      // line on a phase whose metric rows read "Focus here" is the same
      // self-contradicting card severity.ts exists to prevent, just pointed
      // the other way.
      keepDoing: clean ? applyFieldBudget(p.keepDoing, 'keepDoing', p.phase) : null,
      workOnNext: clean ? applyFieldBudget(p.workOnNext, 'workOnNext', p.phase) : null,
      priorityJoint: clean ? null : (p.priorityJoint as PhaseFeedback['priorityJoint']),
      cue: cueWithinBudget(p.cue, p.phase),
    };
  }

  const catalogByName = new Map(skill.drills.map((d) => [d.name, d]));
  for (const name of rawDrillNames) {
    if (!catalogByName.has(name)) throw new Error(`coach picked unknown drill "${name}"`);
  }
  // Enforced, not just asked for: a drill for a flaw the athlete does not
  // have (an arm-straightening drill for an arm already too straight) is
  // advice that makes the rep worse.
  const allDiffs = new Map(grouped.flatMap((g) => g.diffs.map(({ name, diff }) => [name, diff] as const)));
  const relevant = rawDrillNames.filter((name) => drillTargetsMiss(catalogByName.get(name)!, allDiffs));
  if (relevant.length < rawDrillNames.length) {
    console.warn(`[coach] dropped drills that target no missed metric: ${rawDrillNames.filter((n) => !relevant.includes(n)).join(', ')}`);
  }
  const drillNames = relevant.slice(0, 3);
  // The rationale was written about the model's whole pick; once any of it is
  // dropped it may explain a drill no longer shown, so it goes too.
  const rationaleStillTrue = relevant.length === rawDrillNames.length;

  return {
    source: 'claude',
    perPhaseFeedback,
    // Non-nullable in CoachOutput, same reasoning as headline/observation
    // above - see requiredProse. "overall" stands in for a per-phase name in
    // the warn text since this field has no phase of its own.
    overallFeedback: requiredProse(String(input.overallFeedback ?? ''), 'overallFeedback', 'overall'),
    drillNames,
    // Forced null on zero drills regardless of what the model said, same
    // reasoning as a clean phase's whyItMatters/correction above: a
    // rationale for nothing picked isn't a rationale, it's an invented line.
    drillRationale:
      drillNames.length > 0 && rationaleStillTrue
        ? applyFieldBudget((input.drillRationale as string | null | undefined) ?? null, 'drillRationale', 'overall')
        : null,
    // null on the user's first session, whatever the model said.
    progressNote: priorFlaws
      ? applyFieldBudget((input.progressNote as string | null | undefined) ?? null, 'progressNote', 'overall')
      : null,
  };
}
