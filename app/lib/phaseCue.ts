import type { PhaseFeedback } from './api';

/** The one line to take into the next rep for a phase. The coach's own
 * `cue` when it wrote one within budget; otherwise, for rows written before
 * 2026-09-19 or a cue nulled for length, the first sentence of the longer
 * correction / workOnNext, so an older attempt still gets a short first
 * screen instead of a paragraph. */
export function phaseCue(feedback: PhaseFeedback | undefined): string | null {
  if (!feedback) return null;
  if (feedback.cue) return feedback.cue;
  const long = feedback.correction ?? feedback.workOnNext ?? null;
  return long ? firstSentence(long) : null;
}

function firstSentence(text: string): string {
  const match = text.trim().match(/^.*?[.!?](?=\s|$)/);
  return match ? match[0] : text.trim();
}
