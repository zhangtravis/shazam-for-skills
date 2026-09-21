import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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

  it('passes through the model\'s drill rationale', async () => {
    const result = await generateFeedback({ ...base, client: fakeClient(toolUseResponse(makeToolInput())) });
    expect(result.drillRationale).toBe(makeToolInput().drillRationale);
  });

  it('forces drillRationale to null when no drills were picked, whatever the model wrote', async () => {
    const input = { ...makeToolInput(), drillNames: [], drillRationale: 'invented rationale for nothing' };
    const result = await generateFeedback({ ...base, client: fakeClient(toolUseResponse(input)) });
    expect(result.drillNames).toEqual([]);
    expect(result.drillRationale).toBeNull();
  });

  it('rejects an invented drill name (degrades to fallback)', async () => {
    // The fallback path this degrades to also warns (makeDiff()'s flagged
    // list overruns FIELD_BUDGETS.drillRationale - see fallback.test.ts);
    // expected here, not what this test is about, so keep it quiet.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const input = { ...makeToolInput(), drillNames: ['Made-up drill'] };
    const result = await generateFeedback({ ...base, client: fakeClient(toolUseResponse(input)) });
    expect(result.source).toBe('fallback');
    warn.mockRestore();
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

describe('generateFeedback — widened per-phase shape', () => {
  /** One phase entry in the widened tool-input shape. */
  function phase(over: Record<string, unknown>) {
    return { headline: 'h', observation: 'o', whyItMatters: 'w', correction: 'c', priorityJoint: 'elbow', cue: 'c', ...over };
  }

  function respondWith(phases: Array<Record<string, unknown>>) {
    return fakeClient(toolUseResponse({ ...makeToolInput(), phases }));
  }

  it('returns the widened per-phase shape', async () => {
    const result = await generateFeedback({ ...base, client: fakeClient(toolUseResponse(makeToolInput())) });
    const release = result.perPhaseFeedback.release!;
    expect(release.headline).toBeTruthy();
    expect(release.observation).toBeTruthy();
    expect(release.whyItMatters).toBeTruthy();
    expect(release.correction).toBeTruthy();
  });

  it('derives each phase severity from the diff, not from the model', async () => {
    const result = await generateFeedback({ ...base, client: fakeClient(toolUseResponse(makeToolInput())) });
    expect(result.perPhaseFeedback.setup!.severity).toBe('major');
    expect(result.perPhaseFeedback.dip!.severity).toBe('good');
    expect(result.perPhaseFeedback.release!.severity).toBe('major');
    // Zero-width band (one reference clip) - flagged, but capped at minor.
    expect(result.perPhaseFeedback.followThrough!.severity).toBe('minor');
  });

  it('forces a clean phase to good, keeps its observation, and nulls the rest', async () => {
    // `kneeBend` is in band, so `dip` is clean no matter what the model says
    // about it - there is nothing out of band to explain or correct, and no
    // flaw to circle.
    const client = respondWith([
      phase({ phase: 'dip', whyItMatters: 'model invented a mechanism', correction: 'and a fix', priorityJoint: 'knee' }),
    ]);
    const dip = (await generateFeedback({ ...base, client })).perPhaseFeedback.dip!;
    expect(dip.severity).toBe('good');
    expect(dip.observation).toBe('o');
    expect(dip.whyItMatters).toBeNull();
    expect(dip.correction).toBeNull();
    expect(dip.priorityJoint).toBeNull();
  });

  it('keeps the keep/next pair on a clean phase', async () => {
    const client = respondWith([
      phase({ phase: 'dip', keepDoing: 'that base is repeatable', workOnNext: 'this one rides the loose end' }),
    ]);
    const dip = (await generateFeedback({ ...base, client })).perPhaseFeedback.dip!;
    expect(dip.keepDoing).toBe('that base is repeatable');
    expect(dip.workOnNext).toBe('this one rides the loose end');
  });

  it('strips the keep/next pair from a phase with a real flaw', async () => {
    // `release` has two out-of-band metrics, so a "keep doing" line there
    // would sit above metric rows reading "Focus here".
    const client = respondWith([
      phase({ phase: 'release', keepDoing: 'model praised a flawed phase', workOnNext: 'and softened the flaw' }),
    ]);
    const release = (await generateFeedback({ ...base, client })).perPhaseFeedback.release!;
    expect(release.keepDoing).toBeNull();
    expect(release.workOnNext).toBeNull();
  });

  it('treats a clean phase with the pair omitted entirely as null, not undefined', async () => {
    // An older model response, or a schema change: absent must render the
    // same as null in the app rather than crashing a Beat.
    const client = respondWith([phase({ phase: 'dip' })]);
    const dip = (await generateFeedback({ ...base, client })).perPhaseFeedback.dip!;
    expect(dip.keepDoing).toBeNull();
    expect(dip.workOnNext).toBeNull();
  });

  it('warns but keeps the response when a flagged phase returns a null mechanism', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const client = respondWith([phase({ phase: 'release', whyItMatters: null })]);
    const result = await generateFeedback({ ...base, client });
    expect(result.source).toBe('claude');
    expect(result.perPhaseFeedback.release!.headline).toBe('h');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('release'));
    warn.mockRestore();
  });

  it('passes a within-budget cue through and nulls an over-budget one', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const client = respondWith([
      phase({ phase: 'setup', cue: 'Keep the elbow high' }),
      phase({ phase: 'release', cue: 'one two three four five six seven eight nine ten eleven twelve' }),
    ]);
    const out = await generateFeedback({ ...base, client });
    expect(out.perPhaseFeedback.setup?.cue).toBe('Keep the elbow high');
    expect(out.perPhaseFeedback.release?.cue).toBeNull();
    warn.mockRestore();
  });

  it('applies each field\'s cap - trims an over-budget field to its first sentence', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const client = respondWith([
      phase({
        phase: 'release',
        headline: 'h',
        observation: 'This is the first sentence of the observation. This second sentence pushes the whole field well past its fourteen word cap on its own.',
        whyItMatters: 'This mechanism sentence is short. This trailing sentence is only here to push the combined text past the sixteen word cap for this field.',
        correction: 'Punch the elbow through on the next rep. This trailing sentence exists only to push the field past its fourteen word cap.',
      }),
    ]);
    const out = await generateFeedback({ ...base, client });
    const release = out.perPhaseFeedback.release!;
    expect(release.observation).toBe('This is the first sentence of the observation.');
    expect(release.whyItMatters).toBe('This mechanism sentence is short.');
    expect(release.correction).toBe('Punch the elbow through on the next rep.');
    warn.mockRestore();
  });

  it('keeps observation\'s first sentence rather than nulling it when even that stays over budget', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const overrun =
      'This single run-on observation sentence has no internal punctuation at all so trimming to its first sentence cannot bring it back under the fourteen word cap.';
    const client = respondWith([phase({ phase: 'release', observation: overrun })]);
    const out = await generateFeedback({ ...base, client });
    // Required field: never null, even though it stayed over budget.
    expect(out.perPhaseFeedback.release!.observation).toBe(overrun);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('required field'));
    warn.mockRestore();
  });

  it('strips a digit from a per-phase prose field the same way it trims for length', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const client = respondWith([
      phase({ phase: 'release', correction: 'Bring the elbow up. It should read about 171 degrees at release.' }),
    ]);
    const out = await generateFeedback({ ...base, client });
    expect(out.perPhaseFeedback.release!.correction).toBe('Bring the elbow up.');
    warn.mockRestore();
  });

  it('applies the caps to the top-level fields too: overallFeedback, drillRationale, progressNote', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const input = {
      ...makeToolInput(),
      overallFeedback:
        'The single biggest fix is the elbow at release. This second sentence exists purely to push the field well past its twenty word cap for this attempt.',
      drillRationale:
        'Wall form shooting locks the elbow path first. This second sentence exists only to push the field past its twelve word cap here.',
    };
    const out = await generateFeedback({
      ...base,
      priorFlaws: ['Elbow flare at release'],
      client: fakeClient(toolUseResponse({ ...input, progressNote: 'Cleaner already. This trailing sentence pushes it well past the twelve word progress note cap.' })),
    });
    expect(out.overallFeedback).toBe('The single biggest fix is the elbow at release.');
    expect(out.drillRationale).toBe('Wall form shooting locks the elbow path first.');
    expect(out.progressNote).toBe('Cleaner already.');
    warn.mockRestore();
  });
});

describe('generateFeedback — fallback path', () => {
  // Every test here lands in fallbackCoaching(makeDiff()...), whose flagged
  // list overruns FIELD_BUDGETS.drillRationale by design (see
  // fallback.test.ts) - an expected warn, not what these tests are about.
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    warn.mockRestore();
  });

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
