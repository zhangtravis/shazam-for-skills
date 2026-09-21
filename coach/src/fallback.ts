import type { MetricName, Phase } from 'pipeline';
import { planCleanPhase } from './bandFit';
import { applyFieldBudget, requiredProse } from './budgets';
import type { PhaseDiffGroup } from './contract';
import { drillTargetsMiss, metricInfoFor, outOfBandSide, whyItMattersFor } from './contract';
import { severityForPhase } from './severity';
import type { CoachOutput, PhaseFeedback, SkillConfig } from './types';

/** Deterministic, threshold-based coaching — no API call. Same shape as the
 * Claude path except priorityJoint stays null everywhere: there is no model
 * judgment to anchor a flaw callout to, so rendering skips callouts entirely
 * for fallback output rather than guessing.
 *
 * Every string here obeys the same word caps and no-numbers rule as the
 * Claude path (see budgets.ts), applied on the way out via requiredProse /
 * applyFieldBudget - not hand-verified per template, since a label spliced
 * into a fixed template can run long for a skill this code has never seen
 * (a five-word metric label blows a six-word headline cap on its own). The
 * ONE exception is `whyItMatters`, still quoted verbatim from the skill's
 * authored copy: there is no model here to compress it, and trimming
 * authored mechanism copy to fit a budget is paraphrasing by truncation -
 * exactly what quoting verbatim exists to avoid. It is already vetted prose,
 * not model output at risk of running on. */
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
        headline: requiredProse('Consistent here', 'headline', group.phase),
        observation: requiredProse(
          'All measurements here are within the reference range — keep this consistent.',
          'observation',
          group.phase,
        ),
        whyItMatters: null,
        correction: null,
        ...cleanPhaseLines(group.diffs, skill, group.phase),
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
    // Names which side the athlete is on in body terms, never a value - the
    // same side_meaning the model is handed in the payload (see prompt.ts),
    // read straight off the metric's own authored directions copy so an
    // outage changes the words but never the claim.
    const sideInBodyTerms = sideLabel ?? `${info.label} ${direction === 'above' ? 'above' : 'below'} the reference range`;
    perPhaseFeedback[group.phase] = {
      severity,
      headline: requiredProse(
        sideLabel ? `${sideLabel} than the reference` : `${info.label} is ${direction} the reference`,
        'headline',
        group.phase,
      ),
      observation: requiredProse(
        sideLabel ? `${sideLabel} than the reference on this attempt.` : `${sideInBodyTerms} on this attempt.`,
        'observation',
        group.phase,
      ),
      // Quoted verbatim, never paraphrased, and never budget-trimmed: there
      // is no model here to combine across metrics or to compress this
      // copy, and inventing (or truncating) a mechanism is exactly what
      // quoting the authored text verbatim exists to prevent. See the
      // module doc comment above.
      whyItMatters: whyItMattersFor(info, direction),
      correction: applyFieldBudget(
        `Aim to bring it ${direction === 'above' ? 'down' : 'up'} toward the reference on your next attempts.`,
        'correction',
        group.phase,
      ),
      // Null on a flawed phase: a "keep doing" line beside metric rows reading
      // "Focus here" is the same self-contradicting card severity.ts prevents.
      keepDoing: null,
      workOnNext: null,
      // The label is deliberately absent here. The observation line directly
      // above already names the metric and the side, so this line refers to
      // "it" instead. Splicing a label that already carries a preposition
      // (e.g., "Hip thrust toward the ball") into a template would produce
      // unreadable double prepositions like "toward...toward".
      priorityJoint: null,
      // Deterministic text has no feel-cue to give; the app derives one from
      // `correction`.
      cue: null,
    };
  }

  const overallFeedback = requiredProse(
    flagged.length === 0
      ? 'Every measurement landed inside the reference range, a very consistent attempt. Focus on repeating this motion.'
      : 'Some measurements landed outside the reference range. Focus on the flagged phases above, one fix at a time.',
    'overallFeedback',
    'overall',
  );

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
      : applyFieldBudget(
          flagged.length === 0
            ? 'Nothing flagged this time. These keep the fundamentals sharp.'
            : `These target ${joinNaturally([...new Set(flagged)].map((name) => metricInfoFor(skill, name).label))}.`,
          'drillRationale',
          'overall',
        );

  return { source: 'fallback', perPhaseFeedback, overallFeedback, drillNames, drillRationale, progressNote: null };
}

/**
 * The clean-phase pair: what to repeat, and what moves next.
 *
 * Deliberately states no number. Nothing is out of band on these phases, so a
 * measurement here reads as a flaw the athlete does not have - the same rule
 * the system prompt gives the model, kept identical on the deterministic path
 * so an outage changes the words but not what they claim.
 *
 * Each template is two short sentences on purpose: for most metric labels
 * both sentences fit the cap and survive; for a long label (a five-word
 * metric name is real, see golf's "Hip thrust toward the ball") the total
 * runs over and `applyFieldBudget` trims to the first sentence, which was
 * written to stand alone. Either way the athlete gets a complete claim, not
 * a sentence cut off mid-thought.
 */
function cleanPhaseLines(
  diffs: PhaseDiffGroup['diffs'],
  skill: SkillConfig,
  phase: string,
): { keepDoing: string | null; workOnNext: string | null } {
  // Same plan the model is handed (see prompt.ts), so an outage changes the
  // words but never which metric they are about.
  const plan = planCleanPhase(diffs);

  const keep = plan.keepDoing;
  const next = plan.workOnNext;
  const nextInfo = next ? metricInfoFor(skill, next.name) : null;

  return {
    keepDoing: keep
      ? applyFieldBudget(
          `${metricInfoFor(skill, keep.name).label} is your most repeatable part here. Keep doing it.`,
          'keepDoing',
          phase,
        )
      : null,
    workOnNext: nextInfo
      ? applyFieldBudget(`${nextInfo.label} rides the loose end of the range. Watch it next.`, 'workOnNext', phase)
      : null,
  };
}

/** "A", "A and B", "A, B, and C" - no Intl.ListFormat dependency for three items. */
function joinNaturally(items: string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(', ')}, and ${items[items.length - 1]}`;
}
