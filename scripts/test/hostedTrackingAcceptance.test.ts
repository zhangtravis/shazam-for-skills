/**
 * Unit tests for hostedTrackingAcceptance.ts. The API is a fake and the clock
 * is virtual: nothing here touches the hosted project, Modal or the network.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { callApi } from '../hostedAcceptance.js';

import {
  CLIP_ENV_VAR, TRACKING_TIMEOUT_MS, cleanUp, driveTracking, runThenCleanUp, formatTimeline, hasCoaching, mimeTypeFor,
  phasesWithoutSeek, progressProblem, resolveClipPath, skippedMessage, type TrackingApi, type TrackingAttemptView,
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

const tracking = (fraction: number | null) =>
  view('tracking', { trackingProgress: fraction === null ? null : { stage: 'body', fraction } });

const failed = (run: { checks: { name: string; passed: boolean }[] }) => run.checks.filter((c) => !c.passed).map((c) => c.name);

describe('driveTracking', () => {
  it('creates, uploads, submits, polls to complete and passes every check', async () => {
    const api = fakeApi([tracking(null), tracking(0.3), view('analyzing'), complete()]);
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

  it("records the tracker's progress samples and checks them", async () => {
    const run = await driveTracking(fakeApi([tracking(null), tracking(0.2), tracking(0.65), view('analyzing'), complete()]), CLIP, fakeClock(), { intervalMs: 1000 });
    expect(run.progress).toEqual([0.2, 0.65]);
    expect(run.checks.find((c) => c.name === 'the tracker reported progress while tracking')).toMatchObject({ passed: true, detail: '20% -> 65%' });
  });

  it('fails the progress check when tracking reported none', async () => {
    const run = await driveTracking(fakeApi([tracking(null), view('analyzing'), complete()]), CLIP, fakeClock(), { intervalMs: 1000 });
    expect(failed(run)).toEqual(['the tracker reported progress while tracking']);
  });

  it('progressProblem rejects out-of-range and backwards samples', () => {
    expect(progressProblem([0.1, 0.5, 0.5, 1])).toBeNull();
    expect(progressProblem([])).toMatch(/no progress/);
    expect(progressProblem([0.1, 1.2])).toMatch(/outside/);
    expect(progressProblem([0.6, 0.4])).toMatch(/backwards/);
  });

  it('keeps a generous default timeout', () => {
    expect(TRACKING_TIMEOUT_MS).toBe(20 * 60_000);
  });

  it('fails when a phase has no seekMs', async () => {
    const frames = { phases: { ready: { seekMs: 100 }, contact: {}, finish: { seekMs: 'x' } } };
    const run = await driveTracking(fakeApi([tracking(0.5), complete()], { getPhaseFrames: async () => frames }), CLIP, fakeClock(), { intervalMs: 1000 });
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
    const run = await driveTracking(fakeApi([tracking(0.5), complete({ coachOutput: { ...GOOD_COACHING, source: 'fallback' } })]), CLIP, fakeClock(), { intervalMs: 1000 });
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

describe('cleanup', () => {
  const okAccount = async () => ({ name: 'account', passed: true, detail: '1/1 deleted' });
  const cleanDeps = (overrides = {}) => ({
    deleteData: vi.fn(async () => ({ status: 200, body: { clipsDeleted: 1 } })),
    deleteAccount: vi.fn(okAccount),
    ...overrides,
  });

  it('deletes the data before the account and passes on clipsDeleted === 1', async () => {
    const order: string[] = [];
    const deps = cleanDeps({
      deleteData: async () => { order.push('data'); return { status: 200, body: { clipsDeleted: 1 } }; },
      deleteAccount: async () => { order.push('account'); return okAccount(); },
    });
    const checks = await cleanUp(deps);
    expect(order).toEqual(['data', 'account']);
    expect(checks.every((c) => c.passed)).toBe(true);
  });

  it('fails when delete-my-data deleted a different number of clips', async () => {
    const checks = await cleanUp(cleanDeps({ deleteData: async () => ({ status: 200, body: { clipsDeleted: 0 } }) }));
    expect(checks[0]).toMatchObject({ passed: false, detail: '200 clipsDeleted=0' });
  });

  it('records a throwing delete-my-data as a failed check and still deletes the account', async () => {
    const deps = cleanDeps({ deleteData: async () => { throw new Error('network down'); } });
    const checks = await cleanUp(deps);
    expect(checks[0]).toMatchObject({ passed: false, detail: 'network down' });
    expect(deps.deleteAccount).toHaveBeenCalledOnce();
  });

  it('records a throwing account deletion as a failed check', async () => {
    const checks = await cleanUp(cleanDeps({ deleteAccount: async () => { throw new Error('no service key'); } }));
    expect(checks.map((c) => c.passed)).toEqual([true, false]);
  });

  it('runs cleanup after a failed run', async () => {
    const deps = cleanDeps();
    const drive = () => driveTracking(fakeApi([view('error', { error: { reason: 'tracking_failed' } })]), CLIP, fakeClock());
    const checks = await runThenCleanUp(drive, deps);
    expect(checks.filter((c) => !c.passed).map((c) => c.name)).toEqual(['attempt completes']);
    expect(deps.deleteData).toHaveBeenCalledOnce();
    expect(deps.deleteAccount).toHaveBeenCalledOnce();
  });

  it('runs cleanup after a timed-out run', async () => {
    const deps = cleanDeps();
    const drive = () => driveTracking(fakeApi([view('tracking')]), CLIP, fakeClock(), { timeoutMs: 5000, intervalMs: 1000 });
    await runThenCleanUp(drive, deps);
    expect(deps.deleteData).toHaveBeenCalledOnce();
    expect(deps.deleteAccount).toHaveBeenCalledOnce();
  });

  it('runs cleanup even when the run itself throws', async () => {
    const deps = cleanDeps();
    const checks = await runThenCleanUp(async () => { throw new Error('boom'); }, deps);
    expect(checks[0]).toMatchObject({ name: 'run completed', passed: false, detail: 'boom' });
    expect(deps.deleteData).toHaveBeenCalledOnce();
    expect(deps.deleteAccount).toHaveBeenCalledOnce();
  });
});

describe('a hung request', () => {
  afterEach(() => vi.unstubAllGlobals());

  // A fetch that never answers on its own and only ends when aborted.
  const hungFetch = () => vi.fn((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
    init.signal?.addEventListener('abort', () => reject(init.signal?.reason));
  }));

  it('callApi aborts after its timeout instead of hanging', async () => {
    vi.stubGlobal('fetch', hungFetch());
    await expect(callApi('https://x.test', '/v1/attempts', { timeoutMs: 20 })).rejects.toThrow();
  });

  it('becomes a failed check and cleanup still runs', async () => {
    vi.stubGlobal('fetch', hungFetch());
    const api: TrackingApi = {
      ...fakeApi([]),
      createAttempt: async () => { await callApi('https://x.test', '/v1/attempts', { timeoutMs: 20 }); return 'a1'; },
    };
    const deps = { deleteData: vi.fn(async () => ({ status: 200, body: { clipsDeleted: 1 } })), deleteAccount: vi.fn(async () => ({ name: 'account', passed: true, detail: '' })) };
    const checks = await runThenCleanUp(() => driveTracking(api, CLIP, fakeClock()), deps);
    expect(checks[0]).toMatchObject({ name: 'run completed', passed: false });
    expect(deps.deleteData).toHaveBeenCalledOnce();
    expect(deps.deleteAccount).toHaveBeenCalledOnce();
  });
});
