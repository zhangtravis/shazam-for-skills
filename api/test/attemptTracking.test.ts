/**
 * Server tracking routes: upload URL, submit-video, the tracker callback,
 * the tracking timeout and phase-frames.
 *
 * The callback tests run the REAL pipeline on a real free-throw clip
 * (pipeline/test/fixtures/real-clip-free-throw-right.json) wrapped as the
 * ClipTracks the GPU tracker writes - the same body landmarks contract - so
 * phases, validity and seek times are the pipeline's own, not canned values.
 * The store is a stateful fake that models each guarded write's contract
 * (startTracking, failTracking, the submit RPC's idempotency).
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  analyzeAttempt, analyzeReferenceClip, buildToleranceProfile, quantizeLandmarks, stillSeekMs,
  type FrameLandmarks, type LateralityConfig, type MetricToleranceProfile,
} from 'pipeline';
import { loadSkill } from 'skill-registry';

/** Lets one test make a skill's registry read fail; every other read is real. */
const registry = vi.hoisted(() => ({ failFor: null as string | null }));
vi.mock('skill-registry', async (original) => {
  const actual = await original<typeof import('skill-registry')>();
  return {
    ...actual,
    loadSkill: (id: string) => {
      if (id === registry.failFor) throw new Error(`skill-registry: ${id} failed validation`);
      return actual.loadSkill(id);
    },
  };
});
import { tracksPath, type PoseExtractionSummary, type QueueStore, type SupabaseStore, type VideoClipRow } from 'supabase-client';
import { buildServer, type ServerOptions } from '../src/server';
import { applyTrackingTimeout, TRACKING_TIMEOUT_MS } from '../src/routes/attemptTracking';
import type { TrackerConfig } from '../src/trackerClient';

const SKILL = 'basketball-free-throw';
const OWNER = 'owner-1';
const CONFIG: TrackerConfig = {
  submitUrl: 'https://tracker.test/submit',
  submitToken: 'submit-token',
  callbackSecret: 'callback-secret',
  publicUrl: 'https://project.supabase.co/functions/v1/api/',
};

const realFrames = JSON.parse(readFileSync(new URL('../../pipeline/test/fixtures/real-clip-free-throw-right.json', import.meta.url), 'utf8')) as FrameLandmarks[];
const referenceFrames = JSON.parse(readFileSync(new URL('../../pipeline/test/fixtures/real-clip-free-throw-right2.json', import.meta.url), 'utf8')) as FrameLandmarks[];

/** The skill's own band, built from a second real clip exactly as rebuild-band would. */
function realBand() {
  const skill = loadSkill(SKILL);
  const reference = analyzeReferenceClip(quantizeLandmarks(referenceFrames), skill.laterality as LateralityConfig, skill);
  const tolerances = Object.fromEntries(skill.metrics.map((metric) => [metric.name, metric.tolerance])) as MetricToleranceProfile;
  return { id: 'band-1', skill: SKILL, metrics: buildToleranceProfile([reference.metrics], tolerances), source_extraction_ids: [], updated_at: '' };
}

/** What the tracker PUTs: a ClipTracks around real MediaPipe body landmarks. */
function clipTracks(body: FrameLandmarks[], trackerVersion = 'tracker-test-1') {
  return {
    formatVersion: 1,
    trackerVersion,
    video: { width: 1080, height: 1920, fps: 30, frameCount: body.length, durationMs: body.at(-1)!.timestampMs + 33 },
    body,
    objects: {},
  };
}

function makeClip(overrides: Partial<VideoClipRow> = {}): VideoClipRow {
  return {
    id: 'clip-1',
    skill: SKILL,
    role: 'attempt',
    source: null,
    generation: null,
    label: null,
    storage_path: `${SKILL}/attempt/clip-1.mov`,
    user_id: OWNER,
    session_id: null,
    processing_status: 'pending',
    processing_error: null,
    tracking_started_at: null,
    tracking_progress: null,
    created_at: '2026-11-11T00:00:00Z',
    ...overrides,
  };
}

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

/**
 * One attempt row, Storage objects and the submit RPC's effects, behind the
 * store methods these routes call. Every write enforces the same guard the
 * real one does, so a route that skips a state check fails here.
 */
function makeWorld(clipOverrides: Partial<VideoClipRow> = {}, { uploaded = true, tracks = clipTracks(realFrames) as unknown } = {}) {
  const clip = makeClip(clipOverrides);
  const objects = new Map<string, unknown>();
  if (uploaded) objects.set(`video-clips/${clip.storage_path}`, 'video bytes');
  objects.set(`tracks/${tracksPath(SKILL, clip.id)}`, tracks);
  const extractions: Array<{ input: Record<string, unknown>; summary: PoseExtractionSummary }> = [];
  const evaluateJobs: unknown[] = [];
  const band = realBand();

  const store = {
    getVideoClipById: vi.fn(async (id: string) => (id === clip.id ? { ...clip } : null)),
    getStorageObjectVersions: vi.fn(async (bucket: string, paths: string[]) =>
      new Map(paths.filter((path) => objects.has(`${bucket}/${path}`)).map((path) => [path, '1']))),
    createSignedUrl: vi.fn(async (bucket: string, path: string, ttl: number) => {
      if (!objects.has(`${bucket}/${path}`)) throw new Error(`createSignedUrl(${bucket}/${path}): Object not found`);
      return `https://storage.test/sign/${bucket}/${path}?ttl=${ttl}`;
    }),
    createSignedUploadUrl: vi.fn(async (bucket: string, path: string, options?: { upsert: boolean }) =>
      `https://storage.test/upload/${bucket}/${path}?upsert=${options?.upsert ?? false}`),
    recordTrackingProgress: vi.fn(async (_id: string, progress: { stage: string; fraction: number }) => {
      if (clip.processing_status !== 'tracking') return false;
      clip.tracking_progress = { ...progress, reportedAt: new Date().toISOString() };
      return true;
    }),
    startTracking: vi.fn(async (id: string) => {
      if (clip.processing_status !== 'pending') throw new Error(`startTracking(${id}): no attempt in 'pending' status with that id`);
      Object.assign(clip, { processing_status: 'tracking', processing_error: null, tracking_started_at: new Date().toISOString() });
    }),
    failTracking: vi.fn(async (_id: string, failure: unknown, guard: { startedAt?: string; includeTimedOut?: boolean } = {}) => {
      const timedOut = clip.processing_status === 'error'
        && (clip.processing_error as { reason?: string } | null)?.reason === 'tracking_timed_out';
      if (clip.processing_status !== 'tracking' && !(guard.includeTimedOut && timedOut)) return false;
      if (guard.startedAt !== undefined && guard.startedAt !== clip.tracking_started_at) return false;
      Object.assign(clip, { processing_status: 'error', processing_error: failure });
      return true;
    }),
    downloadTracks: vi.fn(async (path: string) => {
      if (!objects.has(`tracks/${path}`)) throw new Error(`downloadTracks(tracks/${path}): Object not found`);
      return structuredClone(objects.get(`tracks/${path}`));
    }),
    getReferenceBand: vi.fn(async () => band),
    // The RPC (migration 20261112120000): an analyzing/complete attempt
    // returns its existing extraction; otherwise one row, one evaluate job,
    // and the attempt moves to analyzing - all in one transaction.
    submitExtractionAndEnqueue: vi.fn(async (input: Record<string, unknown>) => {
      if (['analyzing', 'complete'].includes(clip.processing_status ?? '')) return extractions.at(-1)!.summary;
      const summary = {
        id: `extraction-${extractions.length + 1}`, clip_id: clip.id, key_frames: input.keyFrames, phase_seek_ms: input.phaseSeekMs,
      } as unknown as PoseExtractionSummary;
      extractions.push({ input, summary });
      evaluateJobs.push({ clipId: clip.id, extractionId: summary.id, skill: clip.skill });
      Object.assign(clip, { processing_status: 'analyzing', processing_error: null });
      return summary;
    }),
    updateSubmissionFailure: vi.fn(async (_id: string, status: string, failure: unknown) => {
      if (!['pending', 'processing', 'tracking', 'invalid', 'error'].includes(clip.processing_status ?? '')) return false;
      Object.assign(clip, { processing_status: status, processing_error: failure });
      return true;
    }),
    getLatestPoseExtractionSummary: vi.fn(async () => extractions.at(-1)?.summary ?? null),
    deleteObject: vi.fn(async (bucket: string, path: string) => { objects.delete(`${bucket}/${path}`); }),
    // The attempt view's reference lookup.
    getVideoClipByLabel: vi.fn(async () => null),
    getPrimaryReferenceClip: vi.fn(async () => null),
  };
  const owners: string[] = [];
  const createOwnerStore = (userId: string) => { owners.push(userId); return store as unknown as SupabaseStore; };
  return { clip, objects, extractions, evaluateJobs, store, owners, createOwnerStore };
}

type World = ReturnType<typeof makeWorld>;

/** Hosted mode never enqueues outside the submit RPC, so the queue refuses. */
const hostedQueue = { send: vi.fn(async () => { throw new Error('hosted submissions enqueue inside submit_extraction_and_enqueue'); }) } as unknown as QueueStore;

function trackingServer(world: World, overrides: Partial<ServerOptions> = {}) {
  const tracker = { submit: vi.fn(async () => {}) };
  const app = buildServer(world.store as unknown as SupabaseStore, hostedQueue, {
    hosted: true, tracker, trackerConfig: CONFIG,
    callbackStore: world.store as unknown as SupabaseStore, createOwnerStore: world.createOwnerStore,
    ...overrides,
  });
  return { app, tracker };
}

const submitVideo = (app: ReturnType<typeof buildServer>, skill = SKILL) =>
  app.inject({ method: 'POST', url: '/v1/attempts/clip-1/submit-video', payload: { skill } });

const callback = (app: ReturnType<typeof buildServer>, body: Record<string, unknown> = {}, secret = CONFIG.callbackSecret) =>
  app.inject({
    method: 'POST', url: '/v1/internal/tracker-callback', headers: { 'x-tracker-secret': secret },
    payload: { clipId: 'clip-1', status: 'ok', trackerVersion: 'tracker-test-1', gpuSeconds: 12.5, ...body },
  });

afterEach(() => { vi.restoreAllMocks(); registry.failFor = null; });

describe('POST /v1/attempts/:id/video-upload-url', () => {
  it("mints an upsert upload URL for the attempt's own storage path", async () => {
    const world = makeWorld({}, { uploaded: false });
    const { app } = trackingServer(world);
    const response = await app.inject({ method: 'POST', url: '/v1/attempts/clip-1/video-upload-url' });
    expect(response.statusCode).toBe(200);
    // upsert: a retried upload on a flaky connection overwrites the same object.
    expect(response.json()).toEqual({ uploadUrl: `https://storage.test/upload/video-clips/${SKILL}/attempt/clip-1.mov?upsert=true` });
    expect(world.store.createSignedUploadUrl).toHaveBeenCalledWith('video-clips', `${SKILL}/attempt/clip-1.mov`, { upsert: true });
    await app.close();
  });

  it('refuses once tracking has begun, so the video cannot change under the tracker', async () => {
    const world = makeWorld({ processing_status: 'tracking', tracking_started_at: minutesAgo(1) });
    const { app } = trackingServer(world);
    expect((await app.inject({ method: 'POST', url: '/v1/attempts/clip-1/video-upload-url' })).statusCode).toBe(409);
    expect(world.store.createSignedUploadUrl).not.toHaveBeenCalled();
    await app.close();
  });

  it("404s on an unknown or another user's attempt", async () => {
    const world = makeWorld();
    const { app } = trackingServer(world);
    expect((await app.inject({ method: 'POST', url: '/v1/attempts/someone-else/video-upload-url' })).statusCode).toBe(404);
    await app.close();
  });
});

describe('POST /v1/attempts/:id/submit-video', () => {
  it("submit-video starts tracking and sends the skill's objects", async () => {
    const world = makeWorld({ skill: 'tennis-forehand', storage_path: 'tennis-forehand/attempt/clip-1.mov' });
    world.objects.set('video-clips/tennis-forehand/attempt/clip-1.mov', 'video bytes');
    const { app, tracker } = trackingServer(world);

    const response = await submitVideo(app, 'tennis-forehand');

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'tracking' });
    expect(world.clip.processing_status).toBe('tracking');
    expect(tracker.submit).toHaveBeenCalledOnce();
    expect(tracker.submit).toHaveBeenCalledWith({
      clipId: 'clip-1',
      videoUrl: 'https://storage.test/sign/video-clips/tennis-forehand/attempt/clip-1.mov?ttl=3600',
      // Written exactly once per attempt, so no upsert: a second write fails loudly.
      tracksUploadUrl: 'https://storage.test/upload/tracks/tennis-forehand/clip-1.tracks.json.gz?upsert=false',
      objects: [{ name: 'ball', prompt: 'tennis ball' }, { name: 'racket', prompt: 'tennis racket' }],
      callbackUrl: 'https://project.supabase.co/functions/v1/api/v1/internal/tracker-callback',
    });
    await app.close();
  });

  it('sends an empty object list for a body-only skill', async () => {
    const world = makeWorld();
    const { app, tracker } = trackingServer(world);
    expect((await submitVideo(app)).statusCode).toBe(200);
    expect(tracker.submit).toHaveBeenCalledWith(expect.objectContaining({ objects: [] }));
    await app.close();
  });

  it('submit-video is a no-op while already tracking', async () => {
    const world = makeWorld({ processing_status: 'tracking', tracking_started_at: minutesAgo(2) });
    const { app, tracker } = trackingServer(world);
    const response = await submitVideo(app);
    expect(response.json()).toEqual({ status: 'tracking' });
    expect(world.store.startTracking).not.toHaveBeenCalled();
    expect(tracker.submit).not.toHaveBeenCalled();
    await app.close();
  });

  // Ruling R20: the callback carries no job id, so a failed attempt is never
  // tracked again under the same id - the app starts a new attempt instead.
  it.each(['analyzing', 'complete', 'invalid', 'error'] as const)('reports a %s attempt as it is and never re-tracks it', async (status) => {
    const world = makeWorld({ processing_status: status, processing_error: status === 'error' ? { reason: 'tracking_failed', message: 'x' } : null });
    const { app, tracker } = trackingServer(world);
    const response = await submitVideo(app);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status });
    expect(world.store.startTracking).not.toHaveBeenCalled();
    expect(tracker.submit).not.toHaveBeenCalled();
    await app.close();
  });

  it('reports a tracking run older than the timeout as error, and does not start another', async () => {
    const world = makeWorld({ processing_status: 'tracking', tracking_started_at: minutesAgo(11) });
    const { app, tracker } = trackingServer(world);
    expect((await submitVideo(app)).json()).toEqual({ status: 'error' });
    expect(world.clip.processing_error).toMatchObject({ reason: 'tracking_timed_out' });
    expect(tracker.submit).not.toHaveBeenCalled();
    await app.close();
  });

  it('409s before touching state when the video was never uploaded', async () => {
    const world = makeWorld({}, { uploaded: false });
    const { app, tracker } = trackingServer(world);
    const response = await submitVideo(app);
    expect(response.statusCode).toBe(409);
    expect(response.json().error).toMatch(/video has not been uploaded/);
    expect(world.clip.processing_status).toBe('pending');
    expect(tracker.submit).not.toHaveBeenCalled();
    await app.close();
  });

  it('503s naming exactly the missing settings, without changing the pending attempt', async () => {
    const world = makeWorld();
    const { app, tracker } = trackingServer(world, { trackerConfig: { ...CONFIG, submitToken: '', publicUrl: '' } });
    const response = await submitVideo(app);
    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ error: 'tracker not configured: TRACKER_SUBMIT_TOKEN, API_PUBLIC_URL' });
    expect(world.store.startTracking).not.toHaveBeenCalled();
    expect(tracker.submit).not.toHaveBeenCalled();
    await app.close();
  });

  it('503s naming all four settings when none is configured', async () => {
    const world = makeWorld();
    const { app } = trackingServer(world, { trackerConfig: undefined });
    expect((await submitVideo(app)).json()).toEqual({
      error: 'tracker not configured: TRACKER_SUBMIT_URL, TRACKER_SUBMIT_TOKEN, TRACKER_CALLBACK_SECRET, API_PUBLIC_URL',
    });
    await app.close();
  });

  it('marks the attempt error tracking_submit_failed and 502s when the tracker refuses the job', async () => {
    const world = makeWorld();
    const { app, tracker } = trackingServer(world);
    // Deno's fetch errors quote the URL they were sending to.
    const cause = new TypeError('error sending request for url (https://tracker.test/submit): connection refused');
    tracker.submit.mockRejectedValueOnce(cause);
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});

    const response = await submitVideo(app);

    expect(response.statusCode).toBe(502);
    expect(response.json().error).toMatch(/start a new attempt/);
    expect(world.clip.processing_status).toBe('error');
    // A fixed, client-safe message on the attempt; the raw error only in the logs.
    expect(world.clip.processing_error).toEqual({ reason: 'tracking_submit_failed', message: 'the tracker did not accept the job' });
    expect(response.body).not.toContain('tracker.test');
    expect(logged).toHaveBeenCalledWith(expect.any(String), cause);
    // A retry of the same attempt is a no-op, never a second job.
    expect((await submitVideo(app)).json()).toEqual({ status: 'error' });
    expect(tracker.submit).toHaveBeenCalledOnce();
    await app.close();
  });

  it('reports where a fast callback already took the attempt when the submit reply failed', async () => {
    const world = makeWorld();
    const { app, tracker } = trackingServer(world);
    // The job ran and called back before the submit reply was lost.
    tracker.submit.mockImplementationOnce(async () => {
      Object.assign(world.clip, { processing_status: 'analyzing' });
      throw new Error('Tracker submission failed: timed out');
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const response = await submitVideo(app);

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'analyzing' });
    expect(world.clip.processing_status).toBe('analyzing');
  });

  it("resolves the skill's tracked objects before using up the attempt", async () => {
    const world = makeWorld();
    const { app, tracker } = trackingServer(world);
    registry.failFor = SKILL;
    expect((await submitVideo(app)).statusCode).toBe(500);
    expect(world.store.startTracking).not.toHaveBeenCalled();
    expect(world.clip.processing_status).toBe('pending');
    expect(tracker.submit).not.toHaveBeenCalled();
  });

  it('a concurrent submit that loses the start race reports tracking and sends no second job', async () => {
    const world = makeWorld();
    const { app, tracker } = trackingServer(world);
    // The other request flips the row between this one's read and its write.
    world.store.startTracking.mockImplementationOnce(async (id: string) => {
      Object.assign(world.clip, { processing_status: 'tracking', tracking_started_at: new Date().toISOString() });
      throw new Error(`startTracking(${id}): no attempt in 'pending' status with that id`);
    });
    expect((await submitVideo(app)).json()).toEqual({ status: 'tracking' });
    expect(tracker.submit).not.toHaveBeenCalled();
    await app.close();
  });

  it('409s for an attempt the legacy on-device path is processing', async () => {
    const world = makeWorld({ processing_status: 'processing' });
    const { app, tracker } = trackingServer(world);
    expect((await submitVideo(app)).statusCode).toBe(409);
    expect(tracker.submit).not.toHaveBeenCalled();
    await app.close();
  });

  it('400s on a skill that does not match the attempt, 404s on an unknown attempt', async () => {
    const world = makeWorld();
    const { app } = trackingServer(world);
    expect((await submitVideo(app, 'golf-iron-swing')).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: '/v1/attempts/missing/submit-video', payload: { skill: SKILL } })).statusCode).toBe(404);
    expect(world.store.startTracking).not.toHaveBeenCalled();
    await app.close();
  });

  it('refuses on the local server, which has no atomic owner-scoped persistence', async () => {
    const world = makeWorld();
    const { app, tracker } = trackingServer(world, { hosted: false });
    expect((await submitVideo(app)).statusCode).toBe(503);
    expect(world.store.startTracking).not.toHaveBeenCalled();
    expect(tracker.submit).not.toHaveBeenCalled();
    await app.close();
  });
});

describe('POST /v1/internal/tracker-callback', () => {
  const tracking = { processing_status: 'tracking', tracking_started_at: minutesAgo(1) } as const;

  it('tracker callback stores tracks, analyzes, enqueues coaching and deletes the video', async () => {
    const world = makeWorld(tracking);
    const { app } = trackingServer(world);

    const response = await callback(app);

    expect(response.statusCode).toBe(204);
    expect(world.clip.processing_status).toBe('analyzing');
    // Written as the attempt's owner: the RPC requires owner_id = user_id.
    expect(world.owners).toEqual([OWNER]);
    expect(world.extractions).toHaveLength(1);
    expect(world.evaluateJobs).toEqual([{ clipId: 'clip-1', extractionId: 'extraction-1', skill: SKILL }]);

    // The real pipeline's answer on the real clip, recomputed independently.
    const body = quantizeLandmarks(realFrames);
    const expected = analyzeAttempt(body, realBand().metrics, loadSkill(SKILL).laterality as LateralityConfig, loadSkill(SKILL));
    if (!expected.valid) throw new Error('fixture clip should be a valid free throw');
    const stored = world.extractions[0]!.input;
    expect(stored).toMatchObject({
      extractionSource: 'gpu_server',
      tracksPath: `${SKILL}/clip-1.tracks.json.gz`,
      trackerVersion: 'tracker-test-1',
      gpuSeconds: 12.5,
      keyFrames: expected.phases,
      shootingSide: expected.side,
    });
    expect(stored.landmarks).toEqual(body);
    expect(stored.phaseSeekMs).toEqual(Object.fromEntries(
      Object.entries(expected.phases).map(([phase, frame]) => [phase, stillSeekMs(body, frame)]),
    ));

    // The video is gone; the tracks object stays (it is the extraction's source).
    expect(world.objects.has(`video-clips/${world.clip.storage_path}`)).toBe(false);
    expect(world.objects.has(`tracks/${SKILL}/clip-1.tracks.json.gz`)).toBe(true);
    expect(hostedQueue.send).not.toHaveBeenCalled();
    await app.close();
  });

  it("warns when the callback's tracker version differs from the tracks file's, and stores the file's", async () => {
    const world = makeWorld(tracking);
    const { app } = trackingServer(world);
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect((await callback(app, { trackerVersion: 'tracker-test-2' })).statusCode).toBe(204);
    expect(world.extractions[0]!.input.trackerVersion).toBe('tracker-test-1');
    expect(warned).toHaveBeenCalledWith(expect.stringMatching(/tracker-test-2.*tracker-test-1|tracker-test-1.*tracker-test-2/));
  });

  it('tracker callback is idempotent', async () => {
    const world = makeWorld(tracking);
    const { app } = trackingServer(world);
    expect((await callback(app)).statusCode).toBe(204);
    const afterFirst = { ...world.clip };

    expect((await callback(app)).statusCode).toBe(204);

    expect(world.extractions).toHaveLength(1);
    expect(world.evaluateJobs).toHaveLength(1);
    expect(world.clip).toEqual(afterFirst);
    expect(world.store.downloadTracks).toHaveBeenCalledOnce();
    expect(world.store.deleteObject).toHaveBeenCalledOnce();
    await app.close();
  });

  it('two callbacks racing each other still leave one extraction and one coaching job', async () => {
    const world = makeWorld(tracking);
    const { app } = trackingServer(world);
    const responses = await Promise.all([callback(app), callback(app)]);
    expect(responses.map((response) => response.statusCode)).toEqual([204, 204]);
    expect(world.extractions).toHaveLength(1);
    expect(world.evaluateJobs).toHaveLength(1);
    await app.close();
  });

  it('a late callback revives a timed-out attempt', async () => {
    const world = makeWorld({
      processing_status: 'error', tracking_started_at: minutesAgo(12),
      processing_error: { reason: 'tracking_timed_out', message: 'tracking did not finish within 10 minutes' },
    });
    const { app } = trackingServer(world);
    expect((await callback(app)).statusCode).toBe(204);
    expect(world.clip.processing_status).toBe('analyzing');
    expect(world.clip.processing_error).toBeNull();
    expect(world.extractions).toHaveLength(1);
    await app.close();
  });

  it('changes nothing for an attempt that failed for any other reason', async () => {
    const failure = { reason: 'tracking_submit_failed', message: 'Tracker submission returned 500' };
    const world = makeWorld({ processing_status: 'error', processing_error: failure });
    const { app } = trackingServer(world);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect((await callback(app)).statusCode).toBe(204);
    expect(world.clip.processing_error).toEqual(failure);
    expect(world.extractions).toHaveLength(0);
    expect(world.store.downloadTracks).not.toHaveBeenCalled();
    await app.close();
  });

  it("an invalid clip from tracks is marked invalid with the pipeline's reason", async () => {
    // The first second of the real clip: the shooter stands before any shot.
    const body = realFrames.slice(0, 30);
    const world = makeWorld(tracking, { tracks: clipTracks(body) });
    const { app } = trackingServer(world);

    expect((await callback(app)).statusCode).toBe(204);

    const expected = analyzeAttempt(quantizeLandmarks(body), realBand().metrics, loadSkill(SKILL).laterality as LateralityConfig, loadSkill(SKILL));
    if (expected.valid) throw new Error('one second of standing should not be a valid free throw');
    expect(expected.validity.failure).toEqual(expect.any(String));
    expect(world.clip.processing_status).toBe('invalid');
    expect(world.clip.processing_error).toEqual(expected.validity);
    expect(world.extractions).toHaveLength(0);
    expect(world.evaluateJobs).toHaveLength(0);
    // Invalid is final: the video has no further use.
    expect(world.objects.has(`video-clips/${world.clip.storage_path}`)).toBe(false);
    await app.close();
  });

  it("records the tracker's own failure as error tracking_failed with its message", async () => {
    const world = makeWorld(tracking);
    const { app } = trackingServer(world);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const response = await callback(app, { status: 'error', error: 'the video is too long to track' });
    expect(response.statusCode).toBe(204);
    expect(world.clip.processing_status).toBe('error');
    expect(world.clip.processing_error).toEqual({ reason: 'tracking_failed', message: 'the video is too long to track' });
    expect(world.store.downloadTracks).not.toHaveBeenCalled();
    expect(world.objects.has(`video-clips/${world.clip.storage_path}`)).toBe(false);
    await app.close();
  });

  it("replaces a timeout with the tracker's own failure when its error callback arrives late", async () => {
    const world = makeWorld({
      processing_status: 'error', tracking_started_at: minutesAgo(12),
      processing_error: { reason: 'tracking_timed_out', message: 'tracking did not finish within 10 minutes' },
    });
    const { app } = trackingServer(world);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect((await callback(app, { status: 'error', error: 'could not download the video' })).statusCode).toBe(204);
    expect(world.clip.processing_status).toBe('error');
    expect(world.clip.processing_error).toEqual({ reason: 'tracking_failed', message: 'could not download the video' });
  });

  it('marks tracks that break the ClipTracks contract as tracking_failed and 422s', async () => {
    const world = makeWorld(tracking, { tracks: { ...clipTracks(realFrames), formatVersion: 2 } });
    const { app } = trackingServer(world);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const response = await callback(app);
    expect(response.statusCode).toBe(422);
    expect(world.clip.processing_status).toBe('error');
    expect(world.clip.processing_error).toMatchObject({ reason: 'tracking_failed', message: expect.stringContaining('formatVersion') });
    expect(world.extractions).toHaveLength(0);
    await app.close();
  });

  it('fails a tracks download with 500 and keeps the attempt tracking, so the tracker retries', async () => {
    const world = makeWorld(tracking);
    world.objects.delete(`tracks/${SKILL}/clip-1.tracks.json.gz`);
    const { app } = trackingServer(world);
    expect((await callback(app)).statusCode).toBe(500);
    expect(world.clip.processing_status).toBe('tracking');
    expect(world.objects.has(`video-clips/${world.clip.storage_path}`)).toBe(true);
    await app.close();
  });

  it('a failed atomic write keeps the video and the attempt, and the retry succeeds once', async () => {
    const world = makeWorld(tracking);
    const { app } = trackingServer(world);
    world.store.submitExtractionAndEnqueue.mockRejectedValueOnce(new Error('submitExtractionAndEnqueue: connection reset'));
    expect((await callback(app)).statusCode).toBe(500);
    expect(world.clip.processing_status).toBe('tracking');
    expect(world.objects.has(`video-clips/${world.clip.storage_path}`)).toBe(true);
    expect((await callback(app)).statusCode).toBe(204);
    expect(world.extractions).toHaveLength(1);
    expect(world.objects.has(`video-clips/${world.clip.storage_path}`)).toBe(false);
    await app.close();
  });

  it('logs a failed video deletion loudly but still acknowledges the stored attempt', async () => {
    const world = makeWorld(tracking);
    const { app } = trackingServer(world);
    world.store.deleteObject.mockRejectedValueOnce(new Error('deleteObject(video-clips/x): Storage unavailable'));
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await callback(app)).statusCode).toBe(204);
    expect(world.clip.processing_status).toBe('analyzing');
    expect(logged).toHaveBeenCalledWith(expect.stringContaining('could not delete'), expect.any(Error));
    await app.close();
  });

  it('records a missing reference band as error, logs it and acknowledges', async () => {
    const world = makeWorld(tracking);
    world.store.getReferenceBand.mockResolvedValue(null as never);
    const { app } = trackingServer(world);
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await callback(app)).statusCode).toBe(204);
    expect(world.clip.processing_status).toBe('error');
    expect(world.clip.processing_error).toMatch(/no reference_bands row/);
    expect(logged).toHaveBeenCalled();
    await app.close();
  });

  it('tracker callback with a wrong secret is 401', async () => {
    const world = makeWorld(tracking);
    const { app } = trackingServer(world);
    for (const secret of ['wrong-secret', '', CONFIG.submitToken]) {
      expect((await callback(app, {}, secret)).statusCode).toBe(401);
    }
    const noHeader = await app.inject({ method: 'POST', url: '/v1/internal/tracker-callback', payload: { clipId: 'clip-1', status: 'ok' } });
    expect(noHeader.statusCode).toBe(401);
    expect(world.store.getVideoClipById).not.toHaveBeenCalled();
    await app.close();
  });

  it('503s when the callback secret is not configured, rather than accepting anything', async () => {
    const world = makeWorld(tracking);
    const { app } = trackingServer(world, { trackerConfig: { ...CONFIG, callbackSecret: '' } });
    const response = await callback(app, {}, '');
    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({ error: 'tracker not configured: TRACKER_CALLBACK_SECRET' });
    expect(world.store.getVideoClipById).not.toHaveBeenCalled();
    await app.close();
  });

  it('400s on a malformed body', async () => {
    const world = makeWorld(tracking);
    const { app } = trackingServer(world);
    for (const body of [{ status: 'done' }, { gpuSeconds: -1 }, { trackerVersion: 3 }, { clipId: '' }, { error: 42, status: 'error' }]) {
      expect((await callback(app, body)).statusCode).toBe(400);
    }
    expect(world.store.getVideoClipById).not.toHaveBeenCalled();
    await app.close();
  });

  it('404s on an unknown attempt and 409s on one that never started tracking', async () => {
    const world = makeWorld();
    const { app } = trackingServer(world);
    expect((await callback(app, { clipId: 'missing' })).statusCode).toBe(404);
    expect((await callback(app)).statusCode).toBe(409);
    expect(world.clip.processing_status).toBe('pending');
    await app.close();
  });

  it('exists only on the callback server: a user-session server has no such route', async () => {
    const world = makeWorld(tracking);
    const { app } = trackingServer(world, { callbackStore: undefined, createOwnerStore: undefined });
    expect((await callback(app)).statusCode).toBe(404);
    expect(world.store.getVideoClipById).not.toHaveBeenCalled();
    await app.close();
  });

  it('refuses on the local server before anything can be written', async () => {
    const world = makeWorld(tracking);
    const { app } = trackingServer(world, { hosted: false });
    const responses = await Promise.all([callback(app), callback(app)]);
    expect(responses.map((response) => response.statusCode)).toEqual([503, 503]);
    expect(world.extractions).toHaveLength(0);
    expect(world.clip.processing_status).toBe('tracking');
    await app.close();
  });
});

describe('tracker progress events on the callback URL', () => {
  const tracking = { processing_status: 'tracking', tracking_started_at: minutesAgo(1) } as const;
  const progress = (app: ReturnType<typeof buildServer>, body: Record<string, unknown> = {}, secret = CONFIG.callbackSecret) =>
    app.inject({
      method: 'POST', url: '/v1/internal/tracker-callback', headers: { 'x-tracker-secret': secret },
      payload: { clipId: 'clip-1', status: 'progress', stage: 'body', fraction: 0.42, ...body },
    });

  it('stores the latest progress on a tracking attempt and the attempt view returns it', async () => {
    const world = makeWorld(tracking);
    const { app } = trackingServer(world);

    const before = await app.inject({ method: 'GET', url: '/v1/attempts/clip-1' });
    expect(before.json()).toMatchObject({ status: 'tracking', trackingProgress: null });

    const response = await progress(app);
    // 200, never 204: a 204 makes the edge handler wake the coach worker.
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ recorded: true });
    expect(world.store.recordTrackingProgress).toHaveBeenCalledWith('clip-1', { stage: 'body', fraction: 0.42 });

    const after = await app.inject({ method: 'GET', url: '/v1/attempts/clip-1' });
    expect(after.json()).toMatchObject({ status: 'tracking', trackingProgress: { stage: 'body', fraction: 0.42 } });
    expect(after.json().trackingProgress).not.toHaveProperty('reportedAt');
    // Nothing else moved: still tracking, no extraction, the video kept.
    expect(world.extractions).toHaveLength(0);
    expect(world.objects.has(`video-clips/${world.clip.storage_path}`)).toBe(true);
    await app.close();
  });

  it('a progress event that arrives after the final callback changes nothing', async () => {
    const world = makeWorld(tracking);
    const { app } = trackingServer(world);
    await progress(app, { fraction: 0.9 });
    expect((await callback(app)).statusCode).toBe(204);

    const late = await progress(app, { stage: 'upload', fraction: 1 });
    expect(late.statusCode).toBe(200);
    expect(late.json()).toEqual({ recorded: false });
    expect(world.clip.tracking_progress).toMatchObject({ fraction: 0.9 });
    await app.close();
  });

  it('the attempt view shows progress only while tracking, never a stale report', async () => {
    const stale = { stage: 'objects', fraction: 0.7, reportedAt: minutesAgo(2) };
    const world = makeWorld({ processing_status: 'error', processing_error: { reason: 'tracking_failed', message: 'm' }, tracking_progress: stale });
    const { app } = trackingServer(world);
    const view = await app.inject({ method: 'GET', url: '/v1/attempts/clip-1' });
    expect(view.json()).toMatchObject({ status: 'error', trackingProgress: null });
    await app.close();
  });

  it('400s on malformed progress without touching the attempt', async () => {
    const world = makeWorld(tracking);
    const { app } = trackingServer(world);
    for (const body of [{ fraction: 1.5 }, { fraction: -0.1 }, { fraction: '0.5' }, { stage: 'Body' }, { stage: '' }, { stage: 'x'.repeat(33) }, { clipId: '' }]) {
      const response = await progress(app, body);
      expect(response.statusCode).toBe(400);
      expect(response.json()).toEqual({ error: 'invalid tracker progress' });
    }
    expect(world.store.recordTrackingProgress).not.toHaveBeenCalled();
    await app.close();
  });

  it('checks the secret before reading anything', async () => {
    const world = makeWorld(tracking);
    const { app } = trackingServer(world);
    expect((await progress(app, {}, 'wrong-secret')).statusCode).toBe(401);
    expect(world.store.recordTrackingProgress).not.toHaveBeenCalled();
    await app.close();
  });

  it('refuses on the local server like every other tracker event', async () => {
    const world = makeWorld(tracking);
    const { app } = trackingServer(world, { hosted: false });
    expect((await progress(app)).statusCode).toBe(503);
    expect(world.store.recordTrackingProgress).not.toHaveBeenCalled();
    await app.close();
  });
});

describe('tracking timeout', () => {
  it('the attempt view marks tracking older than ten minutes as error tracking_timed_out', async () => {
    const startedAt = new Date(Date.now() - TRACKING_TIMEOUT_MS - 1_000).toISOString();
    const world = makeWorld({ processing_status: 'tracking', tracking_started_at: startedAt });
    const { app } = trackingServer(world);

    const response = await app.inject({ method: 'GET', url: '/v1/attempts/clip-1' });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ status: 'error', error: { reason: 'tracking_timed_out' } });
    // Persisted, guarded by the run the view observed.
    expect(world.store.failTracking).toHaveBeenCalledWith('clip-1', expect.objectContaining({ reason: 'tracking_timed_out' }), { startedAt });
    expect(world.clip.processing_status).toBe('error');
    await app.close();
  });

  it('leaves a tracking run inside the timeout alone', async () => {
    const world = makeWorld({ processing_status: 'tracking', tracking_started_at: minutesAgo(9) });
    const { app } = trackingServer(world);
    expect((await app.inject({ method: 'GET', url: '/v1/attempts/clip-1' })).json().status).toBe('tracking');
    expect(world.store.failTracking).not.toHaveBeenCalled();
    await app.close();
  });

  it('keeps a concurrent completion rather than reporting a timeout it did not write', async () => {
    const row = makeClip({ processing_status: 'tracking', tracking_started_at: new Date(Date.now() - TRACKING_TIMEOUT_MS - 1).toISOString() });
    const lostRace = { failTracking: vi.fn().mockResolvedValue(false) } as unknown as SupabaseStore;
    await applyTrackingTimeout(lostRace, row);
    expect(row.processing_status).toBe('tracking');
  });
});

describe('GET /v1/attempts/:id/phase-frames', () => {
  function phaseStore(summary: Partial<PoseExtractionSummary> | null, clip: VideoClipRow | null = makeClip({ processing_status: 'complete' })) {
    const landmarksRead = vi.fn(async () => { throw new Error('phase-frames must not read the landmarks column'); });
    return {
      getVideoClipById: vi.fn(async () => clip),
      getLatestPoseExtractionSummary: vi.fn(async () => summary && {
        id: 'extraction-9', shooting_side: 'right', key_frames: { setup: 84, release: 115 }, phase_seek_ms: { setup: 3521, release: 4813 }, ...summary,
      }),
      getImageLandmarksAtFrames: vi.fn(async () => ({ setup: [[0.1, 0.2, -0.1, 0.9]], release: null })),
      // The store methods that return the landmarks column.
      getLatestPoseExtraction: landmarksRead,
      getPoseExtractionById: landmarksRead,
    } as unknown as SupabaseStore & { getImageLandmarksAtFrames: ReturnType<typeof vi.fn>; getLatestPoseExtraction: ReturnType<typeof vi.fn> };
  }

  it('phase-frames returns seekMs from phase_seek_ms without reading the landmarks column', async () => {
    const store = phaseStore({});
    const app = buildServer(store, {} as QueueStore, { hosted: true });

    const response = await app.inject({ method: 'GET', url: '/v1/attempts/clip-1/phase-frames' });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      side: 'right',
      phases: {
        setup: { frameIdx: 84, seekMs: 3521, image: [[0.1, 0.2, -0.1, 0.9]] },
        // No body detected on that frame: the still is still grabbed at seekMs,
        // it just has no skeleton to draw.
        release: { frameIdx: 115, seekMs: 4813, image: null },
      },
    });
    expect(store.getImageLandmarksAtFrames).toHaveBeenCalledWith('extraction-9', { setup: 84, release: 115 });
    expect(store.getLatestPoseExtraction).not.toHaveBeenCalled();
    await app.close();
  });

  it('404s before analysis, without a side, and for an extraction stored before seek times existed', async () => {
    for (const summary of [null, { shooting_side: null }, { phase_seek_ms: null }] as const) {
      const app = buildServer(phaseStore(summary as never), {} as QueueStore);
      expect((await app.inject({ method: 'GET', url: '/v1/attempts/clip-1/phase-frames' })).statusCode).toBe(404);
      await app.close();
    }
  });

  it("404s on another user's attempt and on a reference clip", async () => {
    for (const clip of [null, makeClip({ role: 'reference' })]) {
      const store = phaseStore({}, clip);
      const app = buildServer(store, {} as QueueStore);
      expect((await app.inject({ method: 'GET', url: '/v1/attempts/clip-1/phase-frames' })).statusCode).toBe(404);
      expect(store.getImageLandmarksAtFrames).not.toHaveBeenCalled();
      await app.close();
    }
  });

  it('fails loudly when a stored phase has no seek time', async () => {
    const app = buildServer(phaseStore({ phase_seek_ms: { setup: 3521 } }), {} as QueueStore);
    expect((await app.inject({ method: 'GET', url: '/v1/attempts/clip-1/phase-frames' })).statusCode).toBe(500);
    await app.close();
  });
});
