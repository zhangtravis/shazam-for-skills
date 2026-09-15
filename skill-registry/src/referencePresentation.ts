import type { Phases } from 'pipeline';

/** Display-only, visually reviewed frames. Scoring still uses the measured
 * extraction and pooled band. Bind to an extraction, never just a skill: a
 * re-extract can change frame indexing and must receive a fresh review.
 *
 * Forehand review, 2026-09-14: forehand-df27cf8357 contains a camera cut
 * before frame 20. Frames 20/50/179/219 show one player: ready, raised
 * backswing, ball at the strings, follow-through. Automatic 8/20/213/219
 * crossed players and labelled follow-through as contact.
 */
const REVIEWED: Record<string, Phases> = {
  '65b1c2c5-e42d-44e7-b3a0-1c310e77c809': { ready: 20, backswingTop: 50, contact: 179, finish: 219 },
};

export function referencePresentation(extractionId: string, detected: Phases): { renderId: string; phases: Phases } {
  const reviewed = REVIEWED[extractionId];
  // A distinct path prevents old servers pairing newly rendered images with
  // old landmark indices. Increment the suffix whenever this review changes.
  return { renderId: reviewed ? `${extractionId}-review-v1` : extractionId, phases: { ...(reviewed ?? detected) } };
}
