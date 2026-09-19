import type { MetricName, Phase } from 'pipeline';
import { planCleanPhase } from './bandFit';
import type { PhaseDiffGroup } from './contract';
import { drillTargetsMiss, metricInfoFor, outOfBandSide, roundForUnit, whyItMattersFor } from './contract';
import { severityForPhase } from './severity';
import type { CoachOutput, PhaseFeedback, SkillConfig } from './types';

const UNIT_SUFFIX = { deg: '°', s: 's', ratio: 'x' } as const;

function formatValue(value: number, unit: 'deg' | 's' | 'ratio'): string {
  return `${roundForUnit(value, unit)}${UNIT_SUFFIX[unit]}`;
}

/** Deterministic, threshold-based coaching — no API call. Same shape as the
 * Claude path except priorityJoint stays null everywhere: there is no model
 * judgment to anchor a flaw callout to, so rendering skips callouts entirely
 * for fallback output rather than guessing. */
export function fallbackCoaching(grouped: PhaseDiffGroup[], skill: SkillConfig): CoachOutput {
  const perPhaseFeedback: Partial<Record<Phase, PhaseFeedback>> = {};
  const flagged: MetricName[] = [];

  for (const group of grouped) {
    const outOfBand = group.diffs.filter(({ diff }) => !diff.inBand);
    flagged.push(...outOfBand.map(({ name }) => name));

    const severity = severityForPhase(group.diffs);

    if (severity === 'good') {
      perPhaseFeedback[group.phase] = {
        severity,
        headline: 'Consistent here',
        observation: 'All measurements here are within the reference range — keep this part of your motion consistent.',
        whyItMatters: null,
        correction: null,
        ...cleanPhaseLines(group.diffs, skill),
        priorityJoint: null,
        // Deterministic text has no feel-cue to give; the app derives one
        // from correction/workOnNext when this is null.
        cue: null,
      };
      continue;
    }

    // Lead with the largest absolute deviation from the reference mean.
    const worst = outOfBand.reduce((a, b) =>
      Math.abs(b.diff.deltaFromMean) > Math.abs(a.diff.deltaFromMean) ? b : a,
    );
    const info = metricInfoFor(skill, worst.name);
    const side = outOfBandSide(worst.diff);
    const direction = side ?? (worst.diff.deltaFromMean > 0 ? 'above' : 'below');
    const sideLabel = info.directions?.[direction].label;
    perPhaseFeedback[group.phase] = {
      severity,
      headline: sideLabel ? `${sideLabel} than the reference` : `${info.label} is ${direction} the reference`,
      observation:
        `${info.label} measured ${formatValue(worst.diff.userValue, info.unit)}, ` +
        `${direction} the reference of ${formatValue(worst.diff.referenceMean, info.unit)}.`,
      // Quoted verbatim, never paraphrased: there is no model here to combine
      // across metrics, and inventing a mechanism is exactly what the authored
      // copy exists to prevent.
      whyItMatters: whyItMattersFor(info, direction),
      correction:
        `Aim to bring it ${direction === 'above' ? 'down' : 'up'} toward the reference of ` +
        `${formatValue(worst.diff.referenceMean, info.unit)} on your next attempts.`,
      // Null on a flawed phase: a "keep doing" line beside metric rows reading
      // "Focus here" is the same self-contradicting card severity.ts prevents.
      keepDoing: null,
      workOnNext: null,
      // The label is deliberately absent here. The observation line directly above
      // already names the metric and shows both measured and reference values, so
      // this line refers to "it" instead. Splicing a label that already carries a
      // preposition (e.g., "Hip thrust toward the ball") into a template would
      // produce unreadable double prepositions like "toward...toward".
      priorityJoint: null,
      // Deterministic text has no feel-cue to give; the app derives one from
      // `correction`.
      cue: null,
    };
  }

  const total = grouped.reduce((n, g) => n + g.diffs.length, 0);
  const overallFeedback =
    flagged.length === 0
      ? 'Every measurement landed inside the reference range — a very consistent attempt. Focus on repeating this motion.'
      : `${flagged.length} of ${total} measurements landed outside the reference range. Focus on the flagged phases above, one fix at a time.`;

  // Drills that target a flagged metric on the side it missed. Padded from
  // the rest of the catalog ONLY on a clean attempt: with a real flaw, a
  // padded drill aimed at some other fault reads as advice about this rep.
  const allDiffs = new Map(grouped.flatMap((g) => g.diffs.map(({ name, diff }) => [name, diff] as const)));
  const targeted = skill.drills.filter((d) => drillTargetsMiss(d, allDiffs));
  const pool = flagged.length === 0 ? skill.drills : targeted;
  const drillNames = pool.slice(0, 2).map((d) => d.name);

  // Same rule as the Claude path: no rationale for no drills. Otherwise names
  // what's actually flagged rather than a generic "these will help" - there is
  // no model here to write it, but there is no reason for the deterministic
  // path to be less specific than it can be.
  const drillRationale =
    drillNames.length === 0
      ? null
      : flagged.length === 0
        ? 'Nothing flagged this time - these keep the fundamentals sharp.'
        : `These target ${joinNaturally([...new Set(flagged)].map((name) => metricInfoFor(skill, name).label))}.`;

  return { source: 'fallback', perPhaseFeedback, overallFeedback, drillNames, drillRationale, progressNote: null };
}

/**
 * The clean-phase pair: what to repeat, and what moves next.
 *
 * Deliberately states no number. Nothing is out of band on these phases, so a
 * measurement here reads as a flaw the athlete does not have - the same rule
 * the system prompt gives the model, kept identical on the deterministic path
 * so an outage changes the words but not what they claim.
 */
function cleanPhaseLines(
  diffs: PhaseDiffGroup['diffs'],
  skill: SkillConfig,
): { keepDoing: string | null; workOnNext: string | null } {
  // Same plan the model is handed (see prompt.ts), so an outage changes the
  // words but never which metric they are about.
  const plan = planCleanPhase(diffs);

  const keep = plan.keepDoing;
  const next = plan.workOnNext;
  const nextInfo = next ? metricInfoFor(skill, next.name) : null;

  return {
    keepDoing: keep
      ? `${metricInfoFor(skill, keep.name).label} is the most repeatable part of this phase — closest ` +
        'to the reference of anything measured here. Keep doing whatever produced that.'
      : null,
    workOnNext: nextInfo
      ? `${nextInfo.label} is inside the reference range but at the loose end of it — the first ` +
        `thing likely to slip when you tire or go harder. ${nextInfo.whyItMatters}`
      : null,
  };
}

/** "A", "A and B", "A, B, and C" - no Intl.ListFormat dependency for three items. */
function joinNaturally(items: string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(', ')}, and ${items[items.length - 1]}`;
}
