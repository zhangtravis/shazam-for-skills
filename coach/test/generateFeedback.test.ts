import { describe, expect, it, vi } from 'vitest';
import { generateFeedback } from '../src/index';
import { fakeClient, makeDiff, makeSkill, makeToolInput, throwingClient, toolUseResponse } from './fixtures';

// The fallback path logs the failure loudly; keep test output clean.
vi.spyOn(console, 'error').mockImplementation(() => {});

const base = { diff: makeDiff(), skill: makeSkill() };

describe('generateFeedback — Claude path', () => {
  it('returns the CoachOutput shape keyed by pipeline phase names', async () => {
    const result = await generateFeedback({ ...base, client: fakeClient(toolUseResponse(makeToolInput())) });
    expect(result.source).toBe('claude');
    expect(Object.keys(result.perPhaseFeedback)).toEqual(['setup', 'dip', 'release', 'followThrough']);
    expect(result.perPhaseFeedback.setup!.priorityJoint).toBe('elbow');
    expect(result.perPhaseFeedback.dip!.priorityJoint).toBeNull(); // in-band dip
    expect(result.overallFeedback).toContain('elbow flare');
  });

  it('passes through catalog drill names only', async () => {
    const result = await generateFeedback({ ...base, client: fakeClient(toolUseResponse(makeToolInput())) });
    expect(result.drillNames).toEqual(['Wall form shooting', 'One-hand form shots']);
  });

  it('rejects an invented drill name (degrades to fallback)', async () => {
    const input = { ...makeToolInput(), drillNames: ['Made-up drill'] };
    const result = await generateFeedback({ ...base, client: fakeClient(toolUseResponse(input)) });
    expect(result.source).toBe('fallback');
  });

  it('forces progressNote to null on a first session even if the model wrote one', async () => {
    const result = await generateFeedback({ ...base, client: fakeClient(toolUseResponse(makeToolInput())) });
    expect(result.progressNote).toBeNull();
  });

  it('keeps the model progressNote when prior flaws exist', async () => {
    const result = await generateFeedback({
      ...base,
      priorFlaws: ['Elbow flare at set point'],
      client: fakeClient(toolUseResponse(makeToolInput())),
    });
    expect(result.progressNote).toBe('model wrote this unprompted');
  });
});

describe('generateFeedback — fallback path', () => {
  it('falls back on API failure with source "fallback" and no priority joints', async () => {
    const result = await generateFeedback({ ...base, client: throwingClient() });
    expect(result.source).toBe('fallback');
    expect(Object.values(result.perPhaseFeedback).every((p) => p!.priorityJoint === null)).toBe(true);
    expect(Object.keys(result.perPhaseFeedback)).toHaveLength(4); // same shape as the Claude path
    expect(result.drillNames.length).toBeGreaterThanOrEqual(2);
  });

  it('falls back on a safety refusal (HTTP 200, stop_reason "refusal")', async () => {
    const result = await generateFeedback({
      ...base,
      client: fakeClient({ stop_reason: 'refusal', content: [] }),
    });
    expect(result.source).toBe('fallback');
  });

  it('falls back when the response carries no tool_use block', async () => {
    const result = await generateFeedback({
      ...base,
      client: fakeClient({ stop_reason: 'end_turn', content: [{ type: 'text' }] }),
    });
    expect(result.source).toBe('fallback');
  });
});
