import { describe, expect, it, vi } from 'vitest';
import { generateFeedback } from '../src/index';
import { createStubCoachClient } from '../src/stubClient';
import { JOINTS } from '../src/contract';
import { makeDiff, makeSkill } from './fixtures';

// The whole point of COACH_STUB is spending nothing, and "it doesn't call
// Claude" is a claim worth a test rather than a code reading: the call site is
// `opts.client ?? new Anthropic()`, one edit away from being constructed
// eagerly or unconditionally. Detonating the constructor is the strongest
// available proof - if the stub path so much as instantiates the SDK, this
// throws, and no network stubbing is involved to be wrong about.
vi.mock('@anthropic-ai/sdk', () => ({
  default: class {
    constructor() {
      throw new Error('the Anthropic SDK was constructed on the stub path');
    }
  },
}));

// The dev stub (COACH_STUB=1 on coach-worker) exists so the phone -> api ->
// worker -> stills loop can be exercised without paying for a Claude call per
// attempt. These tests pin the two properties that make it safe to leave in
// the tree: it must produce output the REAL parse path accepts, and it must
// never be mistakable for real coaching once stored.

const golfSkill = () => ({ ...makeSkill(), id: 'golf-iron-swing', drills: [] });

describe('generateFeedback with stub: true', () => {
  it('returns coaching without any API call, marked source "stub"', async () => {
    const result = await generateFeedback({ diff: makeDiff(), skill: makeSkill(), stub: true });

    expect(result.source).toBe('stub');
    expect(result.overallFeedback).toContain('[stub]');
  });

  it('never reports "claude" or "fallback" - a dev switch must not look like an outage', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const result = await generateFeedback({ diff: makeDiff(), skill: makeSkill(), stub: true });

    expect(result.source).not.toBe('claude');
    expect(result.source).not.toBe('fallback');
    // fallbackCoaching logs on its way through; reaching it would mean the
    // stub threw and was silently degraded.
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });

  it('covers every phase the skill declares, with a renderable priorityJoint on any flagged phase', async () => {
    const skill = makeSkill();
    const result = await generateFeedback({ diff: makeDiff(), skill, stub: true });

    expect(Object.keys(result.perPhaseFeedback).sort()).toEqual([...skill.phaseOrder].sort());
    // A null priorityJoint (what fallback produces) renders no flaw callout,
    // so a stub that returned null on a FLAGGED phase would leave the stills
    // half of the loop - the half this stub exists to let you work on -
    // untested. A clean phase (severity 'good', computed from makeDiff()'s
    // in-band kneeBend, not from the stub) is the one case where null is
    // correct - parseResult nulls it regardless of what the stub returned.
    for (const phase of skill.phaseOrder) {
      const fb = result.perPhaseFeedback[phase]!;
      if (fb.severity === 'good') {
        expect(fb.priorityJoint).toBeNull();
      } else {
        expect(JOINTS).toContain(fb.priorityJoint);
      }
    }
  });

  it('never constructs the Anthropic SDK - no API call, no spend', async () => {
    // The mock at the top of this file throws from the constructor, so
    // reaching `new Anthropic()` would surface as a fallback (the broad catch)
    // rather than a thrown test. Assert on the source, which cannot lie about
    // which path ran.
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const result = await generateFeedback({ diff: makeDiff(), skill: makeSkill(), stub: true });

    expect(result.source).toBe('stub');
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });

  it('resolves drills without a model - names come from the skill catalog itself', async () => {
    const skill = makeSkill();
    const result = await generateFeedback({ diff: makeDiff(), skill, stub: true });

    // Drill CONTENT (why/how) is never model-authored on any path; only the
    // selection of names is, and the stub takes those from the catalog enum
    // the tool schema was built from.
    expect(result.drillNames.every((n) => skill.drills.some((d) => d.name === n))).toBe(true);
  });

  it('picks drills only from the skill catalog', async () => {
    const skill = makeSkill();
    const result = await generateFeedback({ diff: makeDiff(), skill, stub: true });

    const catalog = skill.drills.map((d) => d.name);
    expect(result.drillNames.length).toBeGreaterThan(0);
    for (const name of result.drillNames) expect(catalog).toContain(name);
  });

  it('handles a skill with an empty drill catalog (golf) instead of 400-ing like the real API did', async () => {
    const result = await generateFeedback({ diff: makeDiff(), skill: golfSkill(), stub: true });

    expect(result.source).toBe('stub');
    expect(result.drillNames).toEqual([]);
  });

  it('yields to an explicitly injected client - that seam belongs to tests', async () => {
    const client = {
      messages: { create: vi.fn().mockResolvedValue({ stop_reason: 'tool_use', content: [] }) },
    };
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    // The fallback path this degrades to also warns (makeDiff()'s flagged
    // list overruns FIELD_BUDGETS.drillRationale - see fallback.test.ts);
    // expected here, not what this test is about.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    // No tool_use block -> the real path throws -> deterministic fallback.
    const result = await generateFeedback({ diff: makeDiff(), skill: makeSkill(), stub: true, client });

    expect(client.messages.create).toHaveBeenCalledOnce();
    expect(result.source).toBe('fallback');
    errors.mockRestore();
    warn.mockRestore();
  });
});

describe('createStubCoachClient', () => {
  it('answers in the real API response shape, from the request tool schema', async () => {
    const client = createStubCoachClient();
    const response = await client.messages.create({
      tools: [
        {
          input_schema: {
            properties: {
              phases: { items: { properties: { phase: { enum: ['address', 'top'] } } } },
              drillNames: { items: { enum: ['Slow-motion swing'] } },
            },
          },
        },
      ],
    });

    expect(response.stop_reason).toBe('tool_use');
    const block = response.content.find((b) => b.type === 'tool_use');
    expect(block?.name).toBe('submit_coaching');
    const input = block!.input as { phases: Array<{ phase: string }>; drillNames: string[] };
    expect(input.phases.map((p) => p.phase)).toEqual(['address', 'top']);
    expect(input.drillNames).toEqual(['Slow-motion swing']);
  });

  it('throws rather than inventing an answer when the request carries no tool', async () => {
    await expect(createStubCoachClient().messages.create({})).rejects.toThrow(/no tool schema/);
  });
});
