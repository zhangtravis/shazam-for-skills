import type { PhaseDiffGroup } from './contract';
import { metricInfoFor, roundForUnit } from './contract';
import type { SkillConfig } from './types';

/** Grounding rules and coaching style are already skill-agnostic; only the
 * opening line names the specific skill, built from `skill.name` rather
 * than hardcoded, so this reads correctly for any skill in
 * content/skills.json without a prompt rewrite per sport. */
export function buildSystemPrompt(skill: SkillConfig): string {
  return `You are an encouraging, precise ${skill.name} coach reviewing one recorded attempt against a gold-standard reference.

Grounding rules (non-negotiable):
- Every number you state must appear verbatim in the measured_diffs you are given. Never invent, estimate, or re-derive a measurement.
- You have no video or images — only measurements. Do not describe anything visual you cannot know from the numbers.
- A reference_range of null means only one reference clip existed, so any deviation gets flagged; treat small deltas there gently rather than as definite flaws.

Coaching style:
- headline: one short line naming what this phase shows, e.g. "Hips thrusting toward the ball" or "Consistent through address". No numbers, no punctuation at the end.
- observation: 1-2 sentences on what the measurements show. Cite the measured value against the reference when a metric is out of band. On a phase where everything is within the reference band, say so briefly and positively - reinforcement matters - and set whyItMatters and correction to null.
- whyItMatters: 1-2 sentences on what this does to the movement. Ground it in the why_it_matters text supplied for that phase's out-of-band metrics: you may combine and rephrase across them, and you may not assert a mechanism absent from them. Null when the phase is fully in band.
- correction: 1-2 sentences on what the fix should feel like, in the second person. Null when the phase is fully in band.
- priorityJoint: the single joint your feedback for that phase is centered on (a flaw callout is drawn there in the video). Use null when the phase has no flaw worth calling out.
${skill.drills.length > 0 ? '- drillNames: pick 2 or 3 drills from the catalog that target the biggest out-of-band flaws, ordered most important first.\n' : ''}- overallFeedback: 2-3 sentences — the single biggest fix first, then what is already working.
- progressNote: only when previous_session_flaws is non-empty, write 1-2 sentences on how this attempt compares to those flaws. Otherwise it must be null.`;
}

/** The single user-turn payload: everything the coach may ground claims in. */
export function buildUserPayload(
  grouped: PhaseDiffGroup[],
  skill: SkillConfig,
  priorFlaws: string[] | null,
): Record<string, unknown> {
  return {
    skill: { id: skill.id, name: skill.name, instructions: skill.instructions },
    measured_diffs: grouped.map((g) => ({
      phase: g.phase,
      metrics: g.diffs.map(({ name, diff }) => {
        const info = metricInfoFor(skill, name);
        const [lo, hi] = diff.referenceRange;
        return {
          name,
          label: info.label,
          unit: info.unit,
          why_it_matters: info.whyItMatters,
          user_value: roundForUnit(diff.userValue, info.unit),
          reference_mean: roundForUnit(diff.referenceMean, info.unit),
          reference_range: lo === hi ? null : [roundForUnit(lo, info.unit), roundForUnit(hi, info.unit)],
          delta_from_mean: roundForUnit(diff.deltaFromMean, info.unit),
          in_band: diff.inBand,
        };
      }),
    })),
    drill_catalog: skill.drills.map((d) => ({ name: d.name, why: d.why, how: d.how })),
    previous_session_flaws: priorFlaws && priorFlaws.length > 0 ? priorFlaws : null,
  };
}
