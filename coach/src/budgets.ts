/** Word-count and no-numbers enforcement for every prose field the coach
 * writes. Renamed from cue.ts: what started as one field's budget (the
 * results page's first screen has a 20-word budget, and the cue was the
 * biggest line on it) is now Travis's second-pass ask applied to the whole
 * output - "far fewer words" and "no measured numbers" - so every field gets
 * a cap and a digit check, not just the cue. One module, because the two
 * checks share the same escape hatch (try the first sentence, then give up)
 * and the same reason for having one: the model cannot be resampled shorter
 * or told to redact a number and retried (claude-sonnet-5 rejects a
 * non-default `temperature`), so over-length or numeric text is tightened or
 * dropped here instead of failing the whole response. */

export const CUE_MAX_WORDS = 8;

/** Word caps for every prose field besides `cue` (which keeps its own
 * stricter one-line rule below - see `cueWithinBudget`). One record so a cap
 * change is a one-line edit instead of a hunt through prompt.ts and index.ts
 * for the number it has to match. */
export const FIELD_BUDGETS = {
  headline: 6,
  observation: 14,
  whyItMatters: 16,
  correction: 14,
  keepDoing: 12,
  workOnNext: 12,
  overallFeedback: 20,
  drillRationale: 12,
  progressNote: 12,
} as const satisfies Record<string, number>;

export type BudgetedField = keyof typeof FIELD_BUDGETS;

function wordCount(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

/** The first sentence of `text` (through the first `.`/`!`/`?` followed by
 * whitespace or the end of the string), or the whole trimmed text when there
 * is no sentence break to find. Exported: `requiredProse` below needs it as
 * the last-resort value for a field that cannot go null. */
export function firstSentence(text: string): string {
  const trimmed = text.trim();
  const match = trimmed.match(/^.*?[.!?](?=\s|$)/);
  return (match ? match[0] : trimmed).trim();
}

/** The cue if it fits the budget and cites no measured value, else null.
 * Over budget or a digit is warned, not thrown: rejecting a whole good
 * response over one bad line would degrade the athlete to fallback text, and
 * the app already derives a cue from correction / workOnNext when this is
 * null. No first-sentence trim, unlike `withinBudget` below - the cue is one
 * line by construction, and a half-sentence cue reads as broken rather than
 * tightened. */
export function cueWithinBudget(cue: string | null | undefined, phase: string): string | null {
  const trimmed = cue?.trim() ?? '';
  if (!trimmed) return null;
  // Same no-numbers rule as every other prose field (see
  // withoutMeasuredValues): the metric rows that used to carry the number
  // are gone from the athlete's view, so a digit in the cue - the biggest
  // line on the results page - has nothing left to anchor it.
  if (/\d/.test(trimmed)) {
    console.warn(`[coach] phase "${phase}" cue cited a measured value - dropping it: "${trimmed}"`);
    return null;
  }
  const words = wordCount(trimmed);
  if (words > CUE_MAX_WORDS) {
    console.warn(`[coach] phase "${phase}" cue is ${words} words (max ${CUE_MAX_WORDS}) - dropping it: "${trimmed}"`);
    return null;
  }
  return trimmed;
}

/** Generic word-count budget for any other prose field. Fits -> the trimmed
 * text. Over budget -> its first sentence, when THAT fits (warned). Over
 * budget even at one sentence -> null (warned). Never throws. */
export function withinBudget(
  text: string | null | undefined,
  maxWords: number,
  field: string,
  phase: string,
): string | null {
  const trimmed = text?.trim() ?? '';
  if (!trimmed) return null;

  const words = wordCount(trimmed);
  if (words <= maxWords) return trimmed;

  const sentence = firstSentence(trimmed);
  const sentenceWords = wordCount(sentence);
  if (sentenceWords <= maxWords) {
    console.warn(
      `[coach] phase "${phase}" ${field} is ${words} words (max ${maxWords}) - trimmed to its first sentence (${sentenceWords} words): "${sentence}"`,
    );
    return sentence;
  }
  console.warn(
    `[coach] phase "${phase}" ${field} is ${words} words (max ${maxWords}), and even its first sentence is ${sentenceWords} - dropping it: "${trimmed}"`,
  );
  return null;
}

/** Strips a prose field that cites a measured value. The metric rows that
 * used to carry the numbers are gone from the athlete's view (the app half
 * of this redesign drops them entirely), so a digit in prose now has nothing
 * to anchor it - it means the model broke the grounding rule, not that the
 * number belongs in front of the athlete. Same escape hatch as
 * `withinBudget`, for the same reason: one numeric sentence should not sink
 * an otherwise-good field. */
export function withoutMeasuredValues(
  text: string | null | undefined,
  field: string,
  phase: string,
): string | null {
  const trimmed = text?.trim() ?? '';
  if (!trimmed) return null;
  if (!/\d/.test(trimmed)) return trimmed;

  const sentence = firstSentence(trimmed);
  if (!/\d/.test(sentence)) {
    console.warn(`[coach] phase "${phase}" ${field} cited a measured value - trimmed to its first sentence: "${sentence}"`);
    return sentence;
  }
  console.warn(`[coach] phase "${phase}" ${field} cited a measured value even in its first sentence - dropping it: "${trimmed}"`);
  return null;
}

/** Runs a field through its word budget and then the no-numbers rule in one
 * pass - the two checks every prose field the model writes (besides `cue`,
 * which has its own combined version above) has to clear. */
export function applyFieldBudget(
  text: string | null | undefined,
  field: BudgetedField,
  phase: string,
): string | null {
  const budgeted = withinBudget(text, FIELD_BUDGETS[field], field, phase);
  return budgeted === null ? null : withoutMeasuredValues(budgeted, field, phase);
}

/** `headline`, `observation` and `overallFeedback` are the three fields that
 * are NOT nullable in PhaseFeedback / CoachOutput - the app renders a
 * missing one as a loading failure, not as an absent line. Unlike every
 * other field, they cannot simply go null when they break a rule, so when
 * `applyFieldBudget` would null one (even its first sentence stayed over
 * budget, or still cited a number), this keeps that first sentence anyway -
 * a line that runs a little long, or that let a number slip past the model,
 * beats no line at all for a field the renderer requires. `applyFieldBudget`
 * has already warned why; this adds why the fallback exists. */
export function requiredProse(raw: string | null | undefined, field: BudgetedField, phase: string): string {
  // Defensive against a malformed or legacy tool-call payload (a phase
  // object missing this key entirely) the same way every other function in
  // this module is: the strict tool schema requires this field, but a test
  // double or an old stored row is not the schema, and a coach util
  // crashing on bad input is a worse failure mode than an empty string.
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return trimmed;
  const enforced = applyFieldBudget(trimmed, field, phase);
  if (enforced !== null) return enforced;
  const sentence = firstSentence(trimmed);
  console.warn(`[coach] phase "${phase}" ${field} stayed over budget or cited a number even in its first sentence - keeping it anyway (required field): "${sentence}"`);
  return sentence;
}
