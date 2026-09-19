import { JOINTS } from './contract';
import type { CoachClient, CoachClientResponse } from './types';

/**
 * DEVELOPMENT ONLY. A `CoachClient` that answers a coach call locally,
 * instantly and for free, in exactly the shape the real API returns: HTTP
 * 200, `stop_reason: 'tool_use'`, one `submit_coaching` tool_use block.
 *
 * It is a fake CLIENT rather than an early return inside `generateFeedback`
 * on purpose - everything downstream of the network hop (the refusal check,
 * the tool_use block lookup, `parseResult`'s drill-catalog validation and
 * priorityJoint handling) runs against stub output exactly as it does
 * against Claude's. A stub that skipped that path could not catch a
 * parse-side regression, which is most of what this path is.
 *
 * The response is derived from the REQUEST's own tool schema, never from a
 * hardcoded phase or drill list: `buildCoachTool` puts the skill's valid
 * phases in a `phase` enum and its catalog in a `drillNames` enum, so
 * reading them back is what keeps this valid for basketball, for golf (whose
 * catalog is empty, so the property is absent entirely - see schema.ts), and
 * for whatever skill is added next, with nothing to keep in sync.
 */
export function createStubCoachClient(): CoachClient {
  return {
    messages: {
      async create(params: { tools?: unknown[] }): Promise<CoachClientResponse> {
        const schema = inputSchemaOf(params);
        const phases = enumAt(schema, ['properties', 'phases', 'items', 'properties', 'phase']);
        const drillNames = enumAt(schema, ['properties', 'drillNames', 'items']);

        return {
          stop_reason: 'tool_use',
          content: [
            {
              type: 'tool_use',
              name: 'submit_coaching',
              input: {
                phases: phases.map((phase, i) => ({
                  phase,
                  // Prefixed so stub coaching is never mistaken for real
                  // coaching in a screenshot, a demo, or a stored row.
                  headline: `[stub] Placeholder headline for ${phase}`,
                  observation: `[stub] Placeholder observation for ${phase}. No Claude call was made.`,
                  whyItMatters: `[stub] Placeholder mechanism for ${phase}.`,
                  correction: `[stub] Placeholder correction for ${phase}.`,
                  // Both halves filled regardless of whether this phase is
                  // clean: the stub cannot see the diff, and parseResult is
                  // what decides which pair survives. Filling both is how the
                  // stub exercises that forcing in either direction.
                  keepDoing: `[stub] Placeholder keep-doing line for ${phase}.`,
                  workOnNext: `[stub] Placeholder work-on-next line for ${phase}.`,
                  // Cycled rather than fixed so a multi-phase attempt
                  // exercises callout rendering at more than one joint.
                  priorityJoint: JOINTS[i % JOINTS.length],
                  // Within CUE_MAX_WORDS so parseResult's budget check passes
                  // through unchanged rather than nulling every stub phase.
                  cue: `[stub] Cue for ${phase}`,
                })),
                overallFeedback: '[stub] Placeholder overall feedback. No Claude call was made.',
                // Absent together (empty catalog) must stay absent: parseResult
                // tolerates undefined but rejects any other non-array, and the
                // real API omits both for a schema that declares no drillNames.
                // Paired, not just drillNames alone, because the real schema
                // requires drillRationale whenever drillNames is present - a
                // stub missing it would never exercise that pass-through path.
                ...(drillNames.length > 0
                  ? { drillNames: drillNames.slice(0, 2), drillRationale: '[stub] Placeholder drill rationale. No Claude call was made.' }
                  : {}),
                progressNote: '[stub] Placeholder progress note.',
              },
            },
          ],
        };
      },
    },
  };
}

function inputSchemaOf(params: { tools?: unknown[] }): Record<string, unknown> {
  const tool = params.tools?.[0] as { input_schema?: Record<string, unknown> } | undefined;
  if (!tool?.input_schema) {
    throw new Error('stub coach client: request carried no tool schema to answer against');
  }
  return tool.input_schema;
}

/** Walks a path into the tool schema and returns the `enum` at the end of it,
 * or [] when that branch is absent (a skill with no drills). Absent is a real
 * case, a non-enum at a path that exists is a schema change this stub has not
 * been updated for - loud, not silent. */
function enumAt(schema: Record<string, unknown>, keys: string[]): string[] {
  let node: unknown = schema;
  for (const key of keys) {
    if (typeof node !== 'object' || node === null) return [];
    node = (node as Record<string, unknown>)[key];
    if (node === undefined) return [];
  }
  const values = (node as { enum?: unknown }).enum;
  if (values === undefined) return [];
  if (!Array.isArray(values)) {
    throw new Error(`stub coach client: expected an enum at ${keys.join('.')}, got ${typeof values}`);
  }
  return values as string[];
}
