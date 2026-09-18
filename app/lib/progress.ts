import type { AttemptView, MetricDiff, PhaseFeedback } from './api';
import { bandSide } from './bandTrack';

/**
 * Everything the results screen derives across a skill's attempts, and the
 * single "what to do next" it leads with. Pure and deterministic: the coach's
 * words are quoted, never re-decided here, and which metric is "the focus" is
 * arithmetic on the diffs - the same way severity is (coach/src/severity.ts),
 * so the card can never disagree with the verdict chips beneath it.
 */

/** How far outside its band a value sits, in band widths. 0 in band. Band
 * widths, not raw units, so a stance ratio and an elbow angle compare. */
export function missInBandWidths(diff: MetricDiff): number {
  if (diff.inBand) return 0;
  const [lo, hi] = diff.referenceRange;
  const width = hi - lo;
  const past = diff.userValue > hi ? diff.userValue - hi : diff.userValue < lo ? lo - diff.userValue : Math.abs(diff.deltaFromMean);
  // A single-clip band has no width to scale by; any miss counts as one.
  return width > 0 ? past / width : 1;
}

export interface NextFocus {
  kind: 'fix' | 'refine';
  phase: string;
  metric: string | null;
  side: 'above' | 'below' | null;
  /** The coach's own line to act on: its correction for a flaw, its
   * workOnNext for a clean rep. Null when the coach has not written it yet. */
  cue: string | null;
}

/**
 * The one thing to take into the next rep.
 *
 * - Any metric out of band: the one furthest past its edge (in band widths),
 *   with that phase's correction.
 * - Nothing out of band: the first phase, in the skill's order, whose coach
 *   named a workOnNext - the thing most likely to slip next.
 * - Null when there are no diffs yet, or a clean rep with nothing named.
 */
export function nextFocus(
  diffs: Record<string, MetricDiff> | null,
  feedback: Partial<Record<string, PhaseFeedback>> | undefined,
  phaseOrder: string[],
): NextFocus | null {
  if (!diffs) return null;
  const entries = Object.entries(diffs);
  const worst = entries
    .filter(([, diff]) => !diff.inBand)
    .sort(([, a], [, b]) => missInBandWidths(b) - missInBandWidths(a))[0];
  if (worst) {
    const [metric, diff] = worst;
    return { kind: 'fix', phase: diff.phase, metric, side: bandSide(diff), cue: feedback?.[diff.phase]?.correction ?? null };
  }
  const refinePhase = phaseOrder.find((phase) => !!feedback?.[phase]?.workOnNext);
  if (!refinePhase) return null;
  return { kind: 'refine', phase: refinePhase, metric: null, side: null, cue: feedback![refinePhase]!.workOnNext ?? null };
}

export interface MetricPoint {
  attemptId: string;
  createdAt: string;
  diff: MetricDiff;
}

/** One metric's values across attempts, oldest first, skipping attempts that
 * did not measure it (still processing, rejected, or measured before the
 * metric existed). */
export function metricHistory(attempts: AttemptView[], metric: string): MetricPoint[] {
  return attempts
    .flatMap((attempt) => {
      const diff = attempt.diffs?.[metric];
      return diff ? [{ attemptId: attempt.attemptId, createdAt: attempt.createdAt, diff }] : [];
    })
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export type Trend = 'closer' | 'further' | 'holding' | 'back-in' | 'slipped' | 'steady-out';

/**
 * How the latest value moved against the previous one, in the terms an
 * athlete cares about: in or out of the band, and nearer to or further from
 * it. Changes smaller than MIN_TREND_CHANGE band widths are "no change" -
 * frame-to-frame measurement noise on a real clip is about that size, and a
 * green arrow for noise is praise the athlete did not earn.
 */
const MIN_TREND_CHANGE = 0.05;

export function trend(previous: MetricDiff, latest: MetricDiff): Trend {
  if (previous.inBand && latest.inBand) return 'holding';
  if (!previous.inBand && latest.inBand) return 'back-in';
  if (previous.inBand && !latest.inBand) return 'slipped';
  const change = missInBandWidths(previous) - missInBandWidths(latest);
  if (change > MIN_TREND_CHANGE) return 'closer';
  if (change < -MIN_TREND_CHANGE) return 'further';
  return 'steady-out';
}

/** The attempt of the same skill immediately before `attempt`, among those
 * that have diffs, or null. */
export function previousAttempt(attempts: AttemptView[], attempt: AttemptView): AttemptView | null {
  return attempts
    .filter((a) => a.skill === attempt.skill && a.attemptId !== attempt.attemptId && a.diffs && a.createdAt < attempt.createdAt)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null;
}

/** Distinct calendar days (local time) with at least one attempt, counting
 * back from `now` while there is no gap - the athlete's current streak. */
export function dayStreak(attempts: AttemptView[], now: Date): number {
  const days = new Set(attempts.map((a) => localDayKey(new Date(a.createdAt))));
  let streak = 0;
  const cursor = new Date(now);
  // Today not practised yet does not break a streak that ran through
  // yesterday - the athlete still has today to keep it.
  if (!days.has(localDayKey(cursor))) cursor.setDate(cursor.getDate() - 1);
  while (days.has(localDayKey(cursor))) {
    streak += 1;
    cursor.setDate(cursor.getDate() - 1);
  }
  return streak;
}

function localDayKey(date: Date): string {
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}
