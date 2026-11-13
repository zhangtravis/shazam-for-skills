/**
 * Unit tests for hostedTrackingAcceptance.ts. The API is a fake and the clock
 * is virtual: nothing here touches the hosted project, Modal or the network.
 */
import { describe, expect, it, vi } from 'vitest';

import {
  CLIP_ENV_VAR, TRACKING_TIMEOUT_MS, driveTracking, formatTimeline, hasCoaching, mimeTypeFor,
  phasesWithoutSeek, resolveClipPath, skippedMessage, type TrackingApi, type TrackingAttemptView,
} from '../hostedTrackingAcceptance.js';

const CLIP = { bytes: new Uint8Array([1, 2, 3]), extension: 'mov', mimeType: 'video/quicktime' };
const PHASES = { ready: 3, contact: 40, finish: 70 };
const GOOD_COACHING = { source: 'claude', overallFeedback: 'Nice turn.', perPhaseFeedback: {} };
const SEEKS = { side: 'right', phases: { ready: { seekMs: 100 }, contact: { seekMs: 1300 }, finish: { seekMs: 2300 } } };

const view = (status: string, extra: Partial<TrackingAttemptView> = {}): TrackingAttemptView =>
  ({ attemptId: 'a1', status, error: null, ...extra });
const complete = (extra: Partial<TrackingAttemptView> = {}) =>
  view('complete', { extraction: { phases: PHASES }, coachOutput: GOOD_COACHING, ...extra });

function fakeClock() {
  let time = 0;
  return { now: () => time, sleep: async (ms: number) => { time += ms; } };
}

function fakeApi(views: TrackingAttemptView[], overrides: Partial<TrackingApi> = {}): TrackingApi & { calls: string[] } {
  const calls: string[] = [];
  let polls = 0;
  return {
    calls,
    createAttempt: vi.fn(async () => { calls.push('create'); return 'a1'; }),
    uploadVideo: vi.fn(async () => { calls.push('upload'); }),
    submitVideo: vi.fn(async () => { calls.push('submit'); }),
    getAttempt: vi.fn(async () => { calls.push('poll'); return views[Math.min(polls++, views.length - 1)]; }),
    getPhaseFrames: vi.fn(async () => SEEKS),
    ...overrides,
  };
}

const failed = (run: { checks: { name: string; passed: boolean }[] }) => run.checks.filter((c) => !c.passed).map((c) => c.name);

describe('driveTracking', () => {
  it('creates, uploads, submits, polls to complete and passes every check', async () => {
    const api = fakeApi([view('tracking'), view('tracking'), view('analyzing'), complete()]);
    const run = await driveTracking(api, CLIP, fakeClock(), { intervalMs: 1000 });
    expect(failed(run)).toEqual([]);
    expect(api.calls.slice(0, 3)).toEqual(['create', 'upload', 'submit']);
    expect(api.createAttempt).toHaveBeenCalledWith('tennis-forehand', 'mov');
    expect(api.submitVideo).toHaveBeenCalledWith('a1', 'tennis-forehand');
    expect(run.checks.map((c) => c.name)).toContain('phase-frames has a seekMs for every phase');
  });

  it('records the status timeline once per change, with elapsed time', async () => {
    const api = fakeApi([view('tracking'), view('tracking'), view('analyzing'), complete()]);
    const run = await driveTracking(api, CLIP, fakeClock(), { intervalMs: 1000 });
    expect(run.timeline.map((entry) => entry.status)).toEqual(['submitted', 'tracking', 'analyzing', 'complete']);
    expect(run.timeline.at(-1)?.atMs).toBe(3000);
    expect(run.totalMs).toBe(3000);
    expect(formatTimeline(run.timeline)).toBe('submitted +0.0s -> tracking +0.0s -> analyzing +2.0s -> complete +3.0s');
  });

  it('fails when the tracker errors, without asserting on frames', async () => {
    const api = fakeApi([view('tracking'), view('error', { error: { reason: 'tracking_failed' } })]);
    const run = await driveTracking(api, CLIP, fakeClock(), { intervalMs: 1000 });
    expect(failed(run)).toEqual(['attempt completes']);
    expect(api.getPhaseFrames).not.toHaveBeenCalled();
  });

  it('fails on an invalid clip', async () => {
    const run = await driveTracking(fakeApi([view('invalid')]), CLIP, fakeClock());
    expect(failed(run)).toEqual(['attempt completes']);
  });

  it('times out instead of polling forever', async () => {
    const clock = fakeClock();
    const api = fakeApi([view('tracking')]);
    const run = await driveTracking(api, CLIP, clock, { timeoutMs: 10_000, intervalMs: 3000 });
    expect(failed(run)).toEqual(['attempt completes']);
    expect(run.checks.at(-1)?.detail).toMatch(/still "tracking" after 10000ms/);
    expect(run.totalMs).toBeGreaterThanOrEqual(10_000);
    expect(run.totalMs).toBeLessThan(10_000 + 3000);
  });

  it('keeps a generous default timeout', () => {
    expect(TRACKING_TIMEOUT_MS).toBe(20 * 60_000);
  });

  it('fails when a phase has no seekMs', async () => {
    const frames = { phases: { ready: { seekMs: 100 }, contact: {}, finish: { seekMs: 'x' } } };
    const run = await driveTracking(fakeApi([complete()], { getPhaseFrames: async () => frames }), CLIP, fakeClock());
    expect(failed(run)).toEqual(['phase-frames has a seekMs for every phase']);
    expect(run.checks.find((c) => !c.passed)?.detail).toBe('missing: contact, finish');
  });

  it('fails when the extraction has no phases at all', async () => {
    const run = await driveTracking(fakeApi([complete({ extraction: { phases: {} } })]), CLIP, fakeClock());
    expect(failed(run)).toContain('phase-frames has a seekMs for every phase');
  });

  it('fails when the evaluation has no coaching', async () => {
    const run = await driveTracking(fakeApi([complete({ coachOutput: null })]), CLIP, fakeClock());
    expect(failed(run)).toContain('evaluation has coaching');
  });

  it('fails canned fallback coaching even though it has words', async () => {
    const run = await driveTracking(fakeApi([complete({ coachOutput: { ...GOOD_COACHING, source: 'fallback' } })]), CLIP, fakeClock());
    expect(failed(run)).toEqual(['coaching came from the real provider']);
  });

  it('turns a throwing API call into a failed check that keeps earlier proof', async () => {
    const api = fakeApi([], { uploadVideo: async () => { throw new Error('video upload -> 403: denied'); } });
    const run = await driveTracking(api, CLIP, fakeClock());
    expect(run.checks.map((c) => `${c.passed ? 'PASS' : 'FAIL'} ${c.name}`)).toEqual(['PASS create attempt', 'FAIL run completed']);
    expect(run.checks[1].detail).toMatch(/403/);
    expect(api.submitVideo).not.toHaveBeenCalled();
  });
});

describe('hasCoaching', () => {
  it('accepts overall or per-phase feedback', () => {
    expect(hasCoaching({ overallFeedback: 'ok' })).toBe(true);
    expect(hasCoaching({ perPhaseFeedback: { contact: 'x' } })).toBe(true);
  });
  it('rejects null, empty and blank coaching', () => {
    expect(hasCoaching(null)).toBe(false);
    expect(hasCoaching({})).toBe(false);
    expect(hasCoaching({ overallFeedback: '  ', perPhaseFeedback: {} })).toBe(false);
  });
});

describe('phasesWithoutSeek', () => {
  it('rejects non-numbers, NaN and negatives, accepts zero', () => {
    const frames = { phases: { a: { seekMs: 0 }, b: { seekMs: Number.NaN }, c: { seekMs: -1 }, d: { seekMs: '5' } } };
    expect(phasesWithoutSeek(['a', 'b', 'c', 'd', 'e'], frames)).toEqual(['b', 'c', 'd', 'e']);
  });
});

describe('clip selection', () => {
  it('SKIPPED names the variable', () => {
    expect(skippedMessage()).toMatch(/^SKIPPED/);
    expect(skippedMessage()).toContain(CLIP_ENV_VAR);
  });
  it('prefers --clip over the env var, and returns null with neither', () => {
    expect(resolveClipPath({ [CLIP_ENV_VAR]: '/env.mov' }, ['node', 'x', '--clip', '/flag.mov'])).toBe('/flag.mov');
    expect(resolveClipPath({ [CLIP_ENV_VAR]: '/env.mov' }, ['node', 'x'])).toBe('/env.mov');
    expect(resolveClipPath({}, ['node', 'x'])).toBeNull();
    expect(resolveClipPath({ [CLIP_ENV_VAR]: '' }, ['node', 'x'])).toBeNull();
  });
  it('derives the upload type from the file extension', () => {
    expect(mimeTypeFor('/a/clip.MOV')).toEqual({ extension: 'mov', mimeType: 'video/quicktime' });
    expect(mimeTypeFor('/a/clip.mp4')).toEqual({ extension: 'mp4', mimeType: 'video/mp4' });
  });
});
