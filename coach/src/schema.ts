import { JOINTS } from './contract';

/** Builds the strict tool-use schema for the coach call.
 *
 * `strict: true` + forced tool_choice guarantees the model's output validates
 * against this schema — no JSON repair or retry loop needed. Two enum tricks
 * do grounding work the prompt alone can't guarantee:
 * - drillNames items are an enum of catalog names, so the model cannot
 *   invent a drill (the caller resolves names to full Drill objects).
 * - priorityJoint is an enum of side-agnostic joints, so a callout target is
 *   always a joint the renderer knows how to resolve.
 */
export function buildCoachTool(phases: string[], drillNames: string[]): Record<string, unknown> {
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
            properties: {
              phase: { type: 'string', enum: phases },
              feedback: { type: 'string' },
              priorityJoint: {
                anyOf: [{ type: 'string', enum: JOINTS }, { type: 'null' }],
              },
            },
            required: ['phase', 'feedback', 'priorityJoint'],
            additionalProperties: false,
          },
        },
        overallFeedback: { type: 'string' },
        drillNames: {
          type: 'array',
          items: { type: 'string', enum: drillNames },
        },
        progressNote: { anyOf: [{ type: 'string' }, { type: 'null' }] },
      },
      required: ['phases', 'overallFeedback', 'drillNames', 'progressNote'],
      additionalProperties: false,
    },
  };
}
