import { JOINTS } from './contract';

/** Builds the strict tool-use schema for the coach call.
 *
 * `strict: true` + forced tool_choice guarantees the model's output validates
 * against this schema — no JSON repair or retry loop needed. Two enum tricks
 * do grounding work the prompt alone can't guarantee:
 * - drillNames items are an enum of catalog names, so the model cannot
 *   invent a drill (the caller resolves names to full Drill objects). A skill
 *   with an EMPTY catalog omits the property entirely instead: `enum: []` is
 *   rejected by the API ("Invalid schema: Enum must be a non-empty array"),
 *   and so is `maxItems: 0` under `strict` - both verified against the real
 *   API. golf-iron-swing ships no drills, so every golf attempt used to 400
 *   here and degrade to the deterministic fallback.
 * - priorityJoint is an enum of side-agnostic joints, so a callout target is
 *   always a joint the renderer knows how to resolve.
 */
export function buildCoachTool(phases: string[], drillNames: string[]): Record<string, unknown> {
  const hasDrills = drillNames.length > 0;
  return {
    name: 'submit_coaching',
    description:
      'Submit the structured coaching result for this attempt. Call exactly once with feedback for every phase listed in measured_diffs.',
    strict: true,
    input_schema: {
      type: 'object',
      properties: {
        phases: {
          type: 'array',
          items: {
            type: 'object',
            // `severity` is deliberately absent: it is computed from the diff in
            // parseResult (see severity.ts), not asked of the model. Asking would
            // invite an answer that contradicts the metric rows rendered directly
            // beneath it on the results card.
            properties: {
              phase: { type: 'string', enum: phases },
              headline: { type: 'string' },
              observation: { type: 'string' },
              // Nullable, not omitted: `strict: true` requires every declared
              // property to be present, so null is how the model says "this
              // phase is clean and has nothing to explain or correct".
              whyItMatters: { anyOf: [{ type: 'string' }, { type: 'null' }] },
              correction: { anyOf: [{ type: 'string' }, { type: 'null' }] },
              // The clean-phase pair, mirroring whyItMatters/correction: those
              // two are null when there is nothing wrong, these two are null
              // when there is. Declared (not omitted) for the same `strict`
              // reason - null is how the model says "not this phase".
              keepDoing: { anyOf: [{ type: 'string' }, { type: 'null' }] },
              workOnNext: { anyOf: [{ type: 'string' }, { type: 'null' }] },
              priorityJoint: {
                anyOf: [{ type: 'string', enum: JOINTS }, { type: 'null' }],
              },
              // Nullable, not omitted, for the same `strict: true` reason as
              // its neighbours: null is how the model says "nothing to cue".
              cue: { anyOf: [{ type: 'string' }, { type: 'null' }] },
            },
            required: ['phase', 'headline', 'observation', 'whyItMatters', 'correction', 'keepDoing', 'workOnNext', 'priorityJoint', 'cue'],
            additionalProperties: false,
          },
        },
        overallFeedback: { type: 'string' },
        ...(hasDrills
          ? {
              drillNames: { type: 'array', items: { type: 'string', enum: drillNames } },
              // Nullable, not omitted: a well-behaved model can still pick zero
              // drills (nothing flagged worth targeting) even when the catalog
              // is non-empty, and that case has no rationale to give.
              drillRationale: { anyOf: [{ type: 'string' }, { type: 'null' }] },
            }
          : {}),
        progressNote: { anyOf: [{ type: 'string' }, { type: 'null' }] },
      },
      required: hasDrills
        ? ['phases', 'overallFeedback', 'drillNames', 'drillRationale', 'progressNote']
        : ['phases', 'overallFeedback', 'progressNote'],
      additionalProperties: false,
    },
  };
}
