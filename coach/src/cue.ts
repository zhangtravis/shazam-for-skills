/** The results page's first screen has a 20-word budget, and the cue is the
 * biggest line on it. Enforced here because the model cannot be sampled
 * shorter (claude-sonnet-5 rejects a non-default temperature). */
export const CUE_MAX_WORDS = 8;

/** The cue if it fits the budget, else null. Over budget is warned, not
 * thrown: rejecting a whole good response over one long line would degrade
 * the athlete to fallback text, and the app already derives a cue from
 * correction / workOnNext when this is null. */
export function cueWithinBudget(cue: string | null | undefined, phase: string): string | null {
  const trimmed = cue?.trim() ?? '';
  if (!trimmed) return null;
  const words = trimmed.split(/\s+/).length;
  if (words > CUE_MAX_WORDS) {
    console.warn(`[coach] phase "${phase}" cue is ${words} words (max ${CUE_MAX_WORDS}) - dropping it: "${trimmed}"`);
    return null;
  }
  return trimmed;
}
