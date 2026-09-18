import { describe, expect, it, vi } from 'vitest';
import { buildCoachTool } from '../src/schema';
import { buildSystemPrompt } from '../src/prompt';
import { generateFeedback } from '../src/index';
import { fakeClient, makeDiff, makeSkill, toolUseResponse } from './fixtures';

vi.spyOn(console, 'error').mockImplementation(() => {});

// golf-iron-swing ships `drillCatalog: []`. That produced `enum: []` in the
// tool schema, which the API rejects outright:
//   400 tools.0.custom: Invalid schema: Enum must be a non-empty array
// Every golf attempt therefore fell back to deterministic coaching, forever,
// with only a console warning. Verified against the real API on 2026-08-30;
// `maxItems: 0` is ALSO rejected under strict ("property 'maxItems' is not
// supported"), so omitting the property is the only shape that works.
describe('buildCoachTool with an empty drill catalog', () => {
  const schemaOf = (drillNames: string[]) =>
    (buildCoachTool(['setup', 'release'], drillNames).input_schema as {
      properties: Record<string, unknown>;
      required: string[];
    });

  it('omits drillNames entirely rather than emitting an empty enum', () => {
    const schema = schemaOf([]);
    expect(schema.properties).not.toHaveProperty('drillNames');
    expect(schema.required).not.toContain('drillNames');
  });

  // drillRationale only makes sense paired with drillNames - a rationale
  // property with nothing to explain would be dead weight in the schema, and
  // an unsatisfiable "explain your drills" instruction with no drills to name.
  it('omits drillRationale alongside drillNames when the catalog is empty', () => {
    const schema = schemaOf([]);
    expect(schema.properties).not.toHaveProperty('drillRationale');
    expect(schema.required).not.toContain('drillRationale');
  });

  it('requires drillRationale alongside drillNames when the catalog has drills', () => {
    const schema = schemaOf(['Wall form shooting']);
    expect(schema.properties).toHaveProperty('drillRationale');
    expect(schema.required).toContain('drillRationale');
  });

  it('never emits an empty enum anywhere in the schema', () => {
    const enums: unknown[][] = [];
    JSON.stringify(buildCoachTool(['setup'], []), (_k, v) => {
      if (Array.isArray(v)) return v;
      if (v && typeof v === 'object' && Array.isArray((v as { enum?: unknown[] }).enum)) {
        enums.push((v as { enum: unknown[] }).enum);
      }
      return v;
    });
    expect(enums.every((e) => e.length > 0)).toBe(true);
  });

  it('still requires and constrains drillNames when the catalog has drills', () => {
    const schema = schemaOf(['Wall form shooting', 'Chair shooting']);
    expect(schema.required).toContain('drillNames');
    expect(schema.properties.drillNames).toEqual({
      type: 'array',
      items: { type: 'string', enum: ['Wall form shooting', 'Chair shooting'] },
    });
  });

  // The prompt asked for "2 or 3 drills from the catalog" even when the
  // catalog was empty - an instruction the schema now makes unsatisfiable.
  it('drops the drill instruction from the system prompt when there are no drills', () => {
    const withDrills = buildSystemPrompt(makeSkill());
    const withoutDrills = buildSystemPrompt({ ...makeSkill(), drills: [] });
    expect(withDrills).toMatch(/drillNames: pick up to 3 drills/);
    expect(withoutDrills).not.toMatch(/drillNames/);
  });
});

// With the property gone from the schema, a well-behaved model returns NO
// drillNames key at all. parseResult required the key and threw, which would
// have turned the 400 into a different failure rather than fixing it - so the
// schema change alone is not enough.
describe('generateFeedback with a drill-less skill', () => {
  const drillLess = { ...makeSkill(), drills: [] };

  it('accepts a tool result with no drillNames key and reports real Claude coaching', async () => {
    const result = await generateFeedback({
      diff: makeDiff(),
      skill: drillLess,
      client: fakeClient(toolUseResponse({
        phases: [{ phase: 'setup', feedback: 'Elbow at 74 vs 85.', priorityJoint: 'elbow' }],
        overallFeedback: 'Work the elbow first.',
        progressNote: null,
      })),
    });

    expect(result.source).toBe('claude');
    expect(result.drillNames).toEqual([]);
    expect(result.overallFeedback).toBe('Work the elbow first.');
  });

  // The guard must still fire for the case it was written for.
  it('still rejects a tool result missing the phases array', async () => {
    const result = await generateFeedback({
      diff: makeDiff(),
      skill: drillLess,
      client: fakeClient(toolUseResponse({ overallFeedback: 'x', progressNote: null })),
    });
    expect(result.source).toBe('fallback');
  });
});
