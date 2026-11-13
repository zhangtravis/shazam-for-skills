import { describe, expect, it, vi } from 'vitest';
import type { SupabaseStore, QueueStore, VideoClipRow } from 'supabase-client';
import { analyzeAttempt, stillSeekMs } from 'pipeline';
import { buildServer } from '../src/server';

// Mocked so submit-extraction tests exercise CONTROL FLOW only (does an
// invalid attempt get marked 'invalid' without enqueueing evaluate_jobs,
// does a valid one persist + enqueue) - pipeline math has its own suite.
// Matches workers/test/mocapWorker.test.ts's identical reasoning/pattern.
vi.mock('pipeline', async (importOriginal) => ({ ...(await importOriginal<object>()), analyzeAttempt: vi.fn() }));

function makeClip(overrides: Partial<VideoClipRow> = {}): VideoClipRow {
  return {
    id: 'clip-1',
    skill: 'basketball-free-throw',
    role: 'attempt',
    source: null,
    generation: null,
    label: null,
    storage_path: 'basketball-free-throw/attempt/123.mp4',
    user_id: null,
    session_id: null,
    processing_status: 'pending',
    processing_error: null,
    tracking_started_at: null,
    tracking_progress: null,
    created_at: '2026-08-02T00:00:00Z',
    ...overrides,
  };
}

/** No `landmarks` field, deliberately: these routes read through
 * `getLatestPoseExtractionSummary`/`getPoseExtractionSummaryById`, whose
 * projection excludes it (POSE_EXTRACTION_SUMMARY_COLUMNS). A fixture that
 * carried landmarks would let a route start reading a 2.73 MB column that is
 * not there in production. */
function extractionFixture(id: string, clipId: string) {
  return {
    id,
    clip_id: clipId,
    fps: 24,
    canonical_yaw_degrees: 0,
    shooting_side: 'right' as const,
    side_corrected: false,
    key_frames: {},
    features: {},
    dtw_confidence: null,
    created_at: '2026-08-02T00:00:00Z',
  };
}

/** Minimal fake satisfying only the methods these routes actually call -
 * same pragmatic style as coach/test/fixtures.ts's fake CoachClient. */
function makeStore(overrides: Partial<Record<keyof SupabaseStore, unknown>> = {}): SupabaseStore {
  return {
    createVideoClip: vi.fn().mockResolvedValue(makeClip()),
    createSignedUploadUrl: vi.fn().mockResolvedValue('https://example.supabase.co/upload?token=abc'),
    ensureBucket: vi.fn().mockResolvedValue(undefined),
    getVideoClipById: vi.fn().mockResolvedValue(null),
    updateProcessingStatus: vi.fn().mockResolvedValue(undefined),
    getPrimaryReferenceClip: vi.fn().mockResolvedValue(null),
    getLatestPoseExtractionSummary: vi.fn().mockResolvedValue(null),
    getPoseExtractionSummaryById: vi.fn().mockResolvedValue(null),
    // Batch reads behind the history list - one call each, however many
    // attempts come back.
    getVideoClipsByIds: vi.fn().mockResolvedValue(new Map()),
    getLatestPoseExtractionSummariesForClips: vi.fn().mockResolvedValue(new Map()),
    createSignedUrls: vi.fn((_bucket: string, paths: string[]) => Promise.resolve(new Map(paths.map((path) => [path, `https://signed/${path}`])))),
    getStorageObjectVersions: vi.fn((_bucket: string, paths: string[]) => Promise.resolve(new Map(paths.map((path) => [path, '1757000000000000'])))),
    getAttemptEvaluationByExtractionId: vi.fn().mockResolvedValue(null),
    listAttemptEvaluationsForSkill: vi.fn().mockResolvedValue([]),
    listSkills: vi.fn().mockResolvedValue(['basketball-free-throw']),
    getReferenceBand: vi.fn().mockResolvedValue(null),
    getVideoClips: vi.fn().mockResolvedValue([]),
    createPoseExtraction: vi.fn().mockImplementation(async input => ({ id: 'extraction-1', key_frames: input.keyFrames })),
    ...overrides,
  } as unknown as SupabaseStore;
}

/** One frame in the exact shape `extract_poses.py` and
 * PoseExtractionHarness.swift both emit - 33 image landmarks
 * `[x, y, z, visibility]` plus 33 world landmarks `[x, y, z]`, at the float
 * precision `JSON.stringify` actually produces for a double. Serialises to
 * ~5 KB, matching a real extraction file's measured mean. */
function realisticFrame(frameIdx: number) {
  const image = Array.from({ length: 33 }, () => [0.5321234567890123, 0.4187654321098765, -0.2934567890123456, 0.9876543210987654]);
  const world = Array.from({ length: 33 }, () => [0.1234567890123456, -0.3456789012345678, 0.2345678901234567]);
  return { frameIdx, timestampMs: Math.floor((frameIdx / 30) * 1000 + 0.5), detected: true, image, world };
}

function makeQueue(overrides: Partial<Record<keyof QueueStore, unknown>> = {}): QueueStore {
  return {
    send: vi.fn().mockResolvedValue(1),
    read: vi.fn().mockResolvedValue(null),
    archive: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  } as unknown as QueueStore;
}

describe('POST /v1/attempts', () => {
  it('creates a pending video_clips row - no upload URL (ADR 0015: no attempt video is ever uploaded)', async () => {
    const store = makeStore();
    const app = buildServer(store, makeQueue());

    const res = await app.inject({ method: 'POST', url: '/v1/attempts', payload: { skill: 'basketball-free-throw' } });

    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.attemptId).toBe('clip-1');
    expect(body.uploadUrl).toBeUndefined();
    expect(store.createVideoClip).toHaveBeenCalledWith(
      expect.objectContaining({ skill: 'basketball-free-throw', role: 'attempt', processingStatus: 'pending' }),
    );
  });

  it('defaults to a .mov storage path when no extension is given (matches the safe iOS-recording default)', async () => {
    const store = makeStore();
    const app = buildServer(store, makeQueue());

    await app.inject({ method: 'POST', url: '/v1/attempts', payload: { skill: 'basketball-free-throw' } });

    expect(store.createVideoClip).toHaveBeenCalledWith(expect.objectContaining({ storagePath: expect.stringMatching(/\.mov$/) }));
  });

  it('builds the storage path with whatever real extension the app sends (expo-camera writes .mov on iOS, not .mp4)', async () => {
    const store = makeStore();
    const app = buildServer(store, makeQueue());

    await app.inject({ method: 'POST', url: '/v1/attempts', payload: { skill: 'basketball-free-throw', extension: 'mp4' } });

    expect(store.createVideoClip).toHaveBeenCalledWith(expect.objectContaining({ storagePath: expect.stringMatching(/\.mp4$/) }));
  });

  it('rejects an extension outside the allowlist - this becomes part of a Storage object path', async () => {
    const app = buildServer(makeStore(), makeQueue());
    const res = await app.inject({ method: 'POST', url: '/v1/attempts', payload: { skill: 'basketball-free-throw', extension: '../evil' } });
    expect(res.statusCode).toBe(400);
  });

  it('rejects a missing skill', async () => {
    const app = buildServer(makeStore(), makeQueue());
    const res = await app.inject({ method: 'POST', url: '/v1/attempts', payload: {} });
    expect(res.statusCode).toBe(400);
  });
});

describe('POST /v1/attempts/:id/submit', () => {
  // ADR 0015 + issue #44: the app now renders its own skeleton overlays
  // on-device and uploads finished PNGs straight to rendered-frames (see
  // submit-extraction's stillUploadUrls below), so there is no worker-side
  // render step left for this route to kick off. It is gone, not repurposed.
  it('no longer exposes POST /submit - nothing renders server-side', async () => {
    const store = makeStore({ getVideoClipById: vi.fn().mockResolvedValue(makeClip()) });
    const app = buildServer(store, makeQueue());

    const response = await app.inject({ method: 'POST', url: '/v1/attempts/clip-1/submit' });

    expect(response.statusCode).toBe(404);
  });
});

describe('POST /v1/attempts/:id/submit-extraction', () => {
  const landmarksBody = { skill: 'basketball-free-throw', landmarks: Array.from({ length: 40 }, (_, index) => realisticFrame(index)) as unknown[] };

  it('404s for an attempt that does not exist', async () => {
    const app = buildServer(makeStore({ getVideoClipById: vi.fn().mockResolvedValue(null) }), makeQueue());
    const res = await app.inject({ method: 'POST', url: '/v1/attempts/missing/submit-extraction', payload: landmarksBody });
    expect(res.statusCode).toBe(404);
  });

  it('rejects a missing skill or malformed landmarks', async () => {
    const app = buildServer(makeStore({ getVideoClipById: vi.fn().mockResolvedValue(makeClip()) }), makeQueue());
    const res = await app.inject({ method: 'POST', url: '/v1/attempts/clip-1/submit-extraction', payload: { skill: 'basketball-free-throw' } });
    expect(res.statusCode).toBe(400);
  });

  // The 2026-09-01 golf regression. This route carries EVERY frame's
  // landmarks as one JSON body, and `buildServer` used to leave Fastify's
  // 1 MiB default `bodyLimit` in place, so anything past ~209 frames -
  // about 7 seconds at 30fps - came back FST_ERR_CTP_BODY_TOO_LARGE. A
  // basketball free throw fit under that; a golf swing did not, and the app
  // sat on "Uploading… 0%" instead of surfacing the 413.
  //
  // 5,020 bytes/frame is measured, not assumed: it is the mean over a real
  // 240-frame extraction (scripts/output/*.landmarks.json, gitignored,
  // which is why this generates equivalent frames rather than reading one).
  // `realisticFrame` therefore uses full-precision doubles - rounding them
  // here would quietly shrink the payload and stop testing the thing that
  // broke.
  it('accepts a full-length swing - several MB of landmarks, well past Fastify\'s 1 MiB default body limit', async () => {
    vi.mocked(analyzeAttempt).mockReturnValue({
      valid: true, side: 'right', fps: 30, phases: { setup: 0, dip: 1, release: 2, followThrough: 3 },
      features: [], metrics: {} as never, canonicalYawDegrees: 0, diffs: {} as never,
    });
    const store = makeStore({
      getVideoClipById: vi.fn().mockResolvedValue(makeClip()),
      getReferenceBand: vi.fn().mockResolvedValue({ id: 'band-1', skill: 'basketball-free-throw', metrics: {}, source_extraction_ids: [], updated_at: '' }),
    });
    const app = buildServer(store, makeQueue());

    // 20s at 30fps - the app's own MAX_ATTEMPT_DURATION_SECONDS cap, the
    // longest clip that can reach this route at all.
    const landmarks = Array.from({ length: 600 }, (_, frameIdx) => realisticFrame(frameIdx));
    const payload = { skill: 'basketball-free-throw', landmarks };
    expect(JSON.stringify(payload).length).toBeGreaterThan(1024 * 1024);

    const res = await app.inject({ method: 'POST', url: '/v1/attempts/clip-1/submit-extraction', payload });

    expect(res.statusCode).toBe(200);
    expect(store.createPoseExtraction).toHaveBeenCalled();
  });

  it('re-derives via pipeline server-side rather than trusting a client-computed diff - on valid input, persists and enqueues evaluate_jobs', async () => {
    vi.mocked(analyzeAttempt).mockReturnValue({
      valid: true, side: 'right', fps: 24, phases: { setup: 0, dip: 1, release: 2, followThrough: 3 },
      features: [], metrics: {} as never, canonicalYawDegrees: 0, diffs: {} as never,
    });
    const store = makeStore({
      getVideoClipById: vi.fn().mockResolvedValue(makeClip()),
      getReferenceBand: vi.fn().mockResolvedValue({ id: 'band-1', skill: 'basketball-free-throw', metrics: {}, source_extraction_ids: [], updated_at: '' }),
      createPoseExtraction: vi.fn().mockImplementation(async input => ({ id: 'extraction-1', key_frames: input.keyFrames })),
    });
    const queue = makeQueue();
    const app = buildServer(store, queue);

    const res = await app.inject({ method: 'POST', url: '/v1/attempts/clip-1/submit-extraction', payload: landmarksBody });

    expect(res.statusCode).toBe(200);
    expect(store.createPoseExtraction).toHaveBeenCalledWith(expect.objectContaining({ extractionSource: 'ios_ondevice' }));
    expect(store.updateProcessingStatus).toHaveBeenCalledWith('clip-1', 'analyzing');
    expect(queue.send).toHaveBeenCalledWith('evaluate_jobs', { extractionId: 'extraction-1', clipId: 'clip-1', skill: 'basketball-free-throw' });
  });

  // Whatever precision a client sends, the server analyzes and stores the
  // same 4-decimal landmarks the app analyzed (pipeline/src/quantize.ts).
  it('analyzes and persists quantized landmarks, never the float noise a client sent', async () => {
    vi.mocked(analyzeAttempt).mockReturnValue({
      valid: true, side: 'right', fps: 30, phases: { setup: 0 }, features: [], metrics: {} as never, canonicalYawDegrees: 0, diffs: {} as never,
    });
    const store = makeStore({
      getVideoClipById: vi.fn().mockResolvedValue(makeClip()),
      getReferenceBand: vi.fn().mockResolvedValue({ id: 'band-1', skill: 'basketball-free-throw', metrics: {}, source_extraction_ids: [], updated_at: '' }),
    });

    const res = await buildServer(store, makeQueue()).inject({
      method: 'POST', url: '/v1/attempts/clip-1/submit-extraction', payload: { skill: 'basketball-free-throw', landmarks: [realisticFrame(0)] },
    });

    expect(res.statusCode).toBe(200);
    const analyzed = vi.mocked(analyzeAttempt).mock.calls.at(-1)![0];
    expect(analyzed[0]!.image![0]).toEqual([0.5321, 0.4188, -0.2935, 0.9877]);
    expect(analyzed[0]!.world![0]).toEqual([0.1235, -0.3457, 0.2346]);
    expect(vi.mocked(store.createPoseExtraction).mock.calls[0]![0].landmarks).toEqual(analyzed);
  });

  // The phone seeks each still at the server's seek time once tracking moves
  // off the phone, so both submission paths store one per phase.
  it('stores each phase\'s still seek time, from the frames it analyzed', async () => {
    vi.mocked(analyzeAttempt).mockReturnValue({
      valid: true, side: 'right', fps: 30, phases: { setup: 0, release: 2 }, features: [], metrics: {} as never, canonicalYawDegrees: 0, diffs: {} as never,
    });
    const store = makeStore({
      getVideoClipById: vi.fn().mockResolvedValue(makeClip()),
      getReferenceBand: vi.fn().mockResolvedValue({ id: 'band-1', skill: 'basketball-free-throw', metrics: {}, source_extraction_ids: [], updated_at: '' }),
    });
    const landmarks = Array.from({ length: 4 }, (_, frameIdx) => realisticFrame(frameIdx));

    const res = await buildServer(store, makeQueue()).inject({
      method: 'POST', url: '/v1/attempts/clip-1/submit-extraction', payload: { skill: 'basketball-free-throw', landmarks },
    });

    expect(res.statusCode).toBe(200);
    const stored = vi.mocked(store.createPoseExtraction).mock.calls[0]![0];
    expect(stored.phaseSeekMs).toEqual({ setup: stillSeekMs(landmarks, 0), release: stillSeekMs(landmarks, 2) });
    expect(stored).toMatchObject({ extractionSource: 'ios_ondevice' });
    expect(stored.tracksPath).toBeUndefined();
  });

  it('mints a signed upload URL for each of the 4 phases so the app can PUT its on-device stills', async () => {
    vi.mocked(analyzeAttempt).mockReturnValue({
      valid: true, side: 'right', fps: 24, phases: { setup: 0, dip: 1, release: 2, followThrough: 3 },
      features: [], metrics: {} as never, canonicalYawDegrees: 0, diffs: {} as never,
    });
    const store = makeStore({
      getVideoClipById: vi.fn().mockResolvedValue(makeClip()),
      getReferenceBand: vi.fn().mockResolvedValue({ id: 'band-1', skill: 'basketball-free-throw', metrics: {}, source_extraction_ids: [], updated_at: '' }),
      createPoseExtraction: vi.fn().mockImplementation(async input => ({ id: 'extraction-1', key_frames: input.keyFrames })),
    });
    const app = buildServer(store, makeQueue());

    const res = await app.inject({ method: 'POST', url: '/v1/attempts/clip-1/submit-extraction', payload: landmarksBody });

    expect(res.statusCode).toBe(200);
    // Never from a request path: it listed every bucket on each call and let
    // a request create one. Ingest tooling owns bucket creation.
    expect(store.ensureBucket).not.toHaveBeenCalled();
    const { stillUploadUrls } = res.json();
    expect(Object.keys(stillUploadUrls).sort()).toEqual(['dip', 'followThrough', 'release', 'setup']);
    expect(store.createSignedUploadUrl).toHaveBeenCalledWith('rendered-frames', 'basketball-free-throw/extraction-1/setup.jpg', { upsert: true });
  });

  // The five-hardcoded-arrays regression, at the route that MINTS the
  // upload URLs: the app PUTs one still per key of `stillUploadUrls`, so a
  // basketball-shaped list here means a golf attempt uploads its four
  // stills to four basketball paths nothing ever reads back.
  it("mints one upload URL per phase THIS attempt resolved, not a fixed basketball four", async () => {
    vi.mocked(analyzeAttempt).mockReturnValue({
      valid: true, side: 'right', fps: 30, phases: { address: 0, top: 10, impact: 20, finish: 30 },
      features: [], metrics: {} as never, canonicalYawDegrees: 0, diffs: {} as never,
    });
    const store = makeStore({
      getVideoClipById: vi.fn().mockResolvedValue(makeClip({ skill: 'golf-iron-swing' })),
      getReferenceBand: vi.fn().mockResolvedValue({ id: 'band-1', skill: 'golf-iron-swing', metrics: {}, source_extraction_ids: [], updated_at: '' }),
    });
    const app = buildServer(store, makeQueue());

    const res = await app.inject({
      method: 'POST', url: '/v1/attempts/clip-1/submit-extraction',
      payload: { skill: 'golf-iron-swing', landmarks: Array.from({ length: 40 }, (_, index) => realisticFrame(index)) },
    });

    expect(res.statusCode).toBe(200);
    const { stillUploadUrls } = res.json();
    expect(Object.keys(stillUploadUrls).sort()).toEqual(['address', 'finish', 'impact', 'top']);
    expect(store.createSignedUploadUrl).toHaveBeenCalledWith('rendered-frames', 'golf-iron-swing/extraction-1/address.jpg', { upsert: true });
  });

  it('mints upload URLs into rendered-frames, keyed by the extraction it just created', async () => {
    vi.mocked(analyzeAttempt).mockReturnValue({
      valid: true, side: 'right', fps: 24, phases: { setup: 0, dip: 1, release: 2, followThrough: 3 },
      features: [], metrics: {} as never, canonicalYawDegrees: 0, diffs: {} as never,
    });
    const store = makeStore({
      getVideoClipById: vi.fn().mockResolvedValue(makeClip()),
      getReferenceBand: vi.fn().mockResolvedValue({ id: 'band-1', skill: 'basketball-free-throw', metrics: {}, source_extraction_ids: [], updated_at: '' }),
      createPoseExtraction: vi.fn().mockImplementation(async input => ({ id: 'extraction-1', key_frames: input.keyFrames })),
    });
    const app = buildServer(store, makeQueue());

    await app.inject({ method: 'POST', url: '/v1/attempts/clip-1/submit-extraction', payload: landmarksBody });

    expect(store.createSignedUploadUrl).toHaveBeenCalledWith(
      'rendered-frames',
      'basketball-free-throw/extraction-1/setup.jpg',
      { upsert: true },
    );
    expect(store.createSignedUploadUrl).not.toHaveBeenCalledWith('attempt-stills', expect.anything(), expect.anything());
  });

  it('on an invalid attempt: marks invalid with the validity reason, does not persist or enqueue', async () => {
    vi.mocked(analyzeAttempt).mockReturnValue({
      valid: false,
      validity: { valid: false, failure: 'insufficient_wrist_travel', message: 'no shot detected', detectionRate: 1, wristTravelBodyFractions: 0.1 },
    });
    const store = makeStore({
      getVideoClipById: vi.fn().mockResolvedValue(makeClip()),
      getReferenceBand: vi.fn().mockResolvedValue({ id: 'band-1', skill: 'basketball-free-throw', metrics: {}, source_extraction_ids: [], updated_at: '' }),
    });
    const queue = makeQueue();
    const app = buildServer(store, queue);

    const res = await app.inject({ method: 'POST', url: '/v1/attempts/clip-1/submit-extraction', payload: landmarksBody });

    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe('invalid');
    expect(store.createPoseExtraction).not.toHaveBeenCalled();
    expect(queue.send).not.toHaveBeenCalled();
    expect(store.updateProcessingStatus).toHaveBeenCalledWith('clip-1', 'invalid', expect.objectContaining({ failure: 'insufficient_wrist_travel' }));
  });

  it('errors, not stuck, when there is no reference band for the skill', async () => {
    const store = makeStore({
      getVideoClipById: vi.fn().mockResolvedValue(makeClip()),
      getReferenceBand: vi.fn().mockResolvedValue(null),
    });
    const app = buildServer(store, makeQueue());

    const res = await app.inject({ method: 'POST', url: '/v1/attempts/clip-1/submit-extraction', payload: landmarksBody });

    expect(res.statusCode).toBe(500);
    expect(store.updateProcessingStatus).toHaveBeenCalledWith('clip-1', 'error', expect.stringContaining('no reference_bands row'));
  });
});

// Ruling R20 and "one instrument": an attempt the GPU tracker owns is never
// re-measured from phone landmarks - not while tracking, not after it failed,
// not after it was analyzed. `tracking_started_at` marks every such attempt.
describe('submit-extraction on a server-tracked attempt', () => {
  const startedAt = '2026-11-11T10:00:00Z';
  it.each([
    ['tracking', { processing_status: 'tracking' as const, tracking_started_at: startedAt }],
    ['tracking_failed', { processing_status: 'error' as const, processing_error: { reason: 'tracking_failed', message: 'x' }, tracking_started_at: startedAt }],
    ['tracking_submit_failed', { processing_status: 'error' as const, processing_error: { reason: 'tracking_submit_failed', message: 'x' }, tracking_started_at: startedAt }],
    ['server-analyzed', { processing_status: 'complete' as const, tracking_started_at: startedAt }],
  ])('409s for a %s attempt and writes nothing, hosted or local', async (_label, overrides) => {
    for (const hosted of [true, false]) {
      vi.mocked(analyzeAttempt).mockClear();
      const store = makeStore({
        getVideoClipById: vi.fn().mockResolvedValue(makeClip(overrides)),
        getReferenceBand: vi.fn().mockResolvedValue({ metrics: {} }),
        updateSubmissionFailure: vi.fn().mockResolvedValue(true),
        submitExtractionAndEnqueue: vi.fn(),
      });
      const queue = makeQueue();
      const response = await buildServer(store, queue, { hosted }).inject({
        method: 'POST', url: '/v1/attempts/clip-1/submit-extraction', payload: { skill: 'basketball-free-throw', landmarks: [realisticFrame(0)] },
      });
      expect(response.statusCode).toBe(409);
      expect(response.json().error).toMatch(/server tracking/);
      expect(analyzeAttempt).not.toHaveBeenCalled();
      for (const write of ['updateProcessingStatus', 'updateSubmissionFailure', 'submitExtractionAndEnqueue', 'createPoseExtraction', 'createSignedUploadUrl'] as const) {
        expect(store[write], write).not.toHaveBeenCalled();
      }
      expect(queue.send).not.toHaveBeenCalled();
    }
  });
});

// The callout pass, ~15s after coaching lands: the app re-draws each still
// with a flaw callout and needs a FRESH set of upload URLs, because a
// Supabase signed upload token is single-use and submit-extraction's set
// was already spent on the base skeleton render.
describe('POST /v1/attempts/:id/still-upload-urls', () => {
  it('mints a FRESH set of upload URLs for the callout pass', async () => {
    const store = makeStore({
      getVideoClipById: vi.fn().mockResolvedValue(makeClip()),
      getLatestPoseExtractionSummary: vi.fn().mockResolvedValue({
        ...extractionFixture('extraction-1', 'clip-1'),
        key_frames: { setup: 0, dip: 1, release: 2, followThrough: 3 },
      }),
    });
    const app = buildServer(store, makeQueue());

    const response = await app.inject({ method: 'POST', url: '/v1/attempts/clip-1/still-upload-urls' });

    expect(response.statusCode).toBe(200);
    expect(Object.keys(response.json().stillUploadUrls).sort()).toEqual(['dip', 'followThrough', 'release', 'setup']);
    expect(store.createSignedUploadUrl).toHaveBeenCalledWith(
      'rendered-frames',
      'basketball-free-throw/extraction-1/setup.jpg',
      { upsert: true },
    );
  });

  // Same regression as submit-extraction's "not a fixed basketball four"
  // test (attempts.test.ts:266-291): a hardcoded basketball phase list here
  // would pass the test above unchanged, since setup/dip/release/followThrough
  // IS basketball's own vocabulary. Golf's distinct phase names are the only
  // thing that can catch a route that ignores extraction.key_frames.
  it('mints upload URLs for whatever phases THIS extraction resolved, not a fixed basketball four', async () => {
    const store = makeStore({
      getVideoClipById: vi.fn().mockResolvedValue(makeClip({ skill: 'golf-iron-swing' })),
      getLatestPoseExtractionSummary: vi.fn().mockResolvedValue({
        ...extractionFixture('extraction-1', 'clip-1'),
        key_frames: { address: 0, top: 10, impact: 20, finish: 30 },
      }),
    });
    const app = buildServer(store, makeQueue());

    const response = await app.inject({ method: 'POST', url: '/v1/attempts/clip-1/still-upload-urls' });

    expect(response.statusCode).toBe(200);
    expect(Object.keys(response.json().stillUploadUrls).sort()).toEqual(['address', 'finish', 'impact', 'top']);
    expect(store.createSignedUploadUrl).toHaveBeenCalledWith(
      'rendered-frames',
      'golf-iron-swing/extraction-1/address.jpg',
      { upsert: true },
    );
    expect(store.createSignedUploadUrl).toHaveBeenCalledWith(
      'rendered-frames',
      'golf-iron-swing/extraction-1/top.jpg',
      { upsert: true },
    );
    expect(store.createSignedUploadUrl).toHaveBeenCalledWith(
      'rendered-frames',
      'golf-iron-swing/extraction-1/impact.jpg',
      { upsert: true },
    );
    expect(store.createSignedUploadUrl).toHaveBeenCalledWith(
      'rendered-frames',
      'golf-iron-swing/extraction-1/finish.jpg',
      { upsert: true },
    );
  });

  it('404s the callout-pass URLs when the attempt has no extraction yet', async () => {
    const store = makeStore({
      getVideoClipById: vi.fn().mockResolvedValue(makeClip()),
      getLatestPoseExtractionSummary: vi.fn().mockResolvedValue(null),
    });
    const app = buildServer(store, makeQueue());

    const response = await app.inject({ method: 'POST', url: '/v1/attempts/clip-1/still-upload-urls' });

    expect(response.statusCode).toBe(404);
  });
});

describe('GET /v1/attempts/:id', () => {
  it('404s for an attempt that does not exist', async () => {
    const app = buildServer(makeStore({ getVideoClipById: vi.fn().mockResolvedValue(null) }), makeQueue());
    const res = await app.inject({ method: 'GET', url: '/v1/attempts/missing' });
    expect(res.statusCode).toBe(404);
  });

  it('reports status with no extraction yet', async () => {
    const store = makeStore({ getVideoClipById: vi.fn().mockResolvedValue(makeClip({ processing_status: 'processing' })) });
    const app = buildServer(store, makeQueue());

    const res = await app.inject({ method: 'GET', url: '/v1/attempts/clip-1' });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.status).toBe('processing');
    expect(body.extraction).toBeNull();
    expect(body.diffs).toBeNull();
  });

  // media.ts's stillUrlsFor had the same hardcoded list: an attempt detail
  // response asked Storage for four basketball stills regardless of skill,
  // so a golf attempt's four real rendered stills were never signed.
  it("signs a rendered-still URL for each phase the extraction resolved, not a fixed basketball four", async () => {
    const store = makeStore({
      getVideoClipById: vi.fn().mockResolvedValue(makeClip({ skill: 'golf-iron-swing', processing_status: 'complete' })),
      getLatestPoseExtractionSummary: vi.fn().mockResolvedValue({
        ...extractionFixture('extraction-1', 'clip-1'),
        key_frames: { address: 0, top: 10, impact: 20, finish: 30 },
      }),
    });
    const app = buildServer(store, makeQueue());

    const res = await app.inject({ method: 'GET', url: '/v1/attempts/clip-1' });

    expect(res.statusCode).toBe(200);
    expect(Object.keys(res.json().stillUrls).sort()).toEqual(['address', 'finish', 'impact', 'top']);
  });

  // Signed URLs get a new token on every signing, so without a version the
  // app's image cache missed on every 2s poll and re-downloaded every still -
  // most of this project's Storage egress. The fragment is never sent to
  // Storage; the app builds its cache key from it (app/lib/stillSource.ts).
  it('tags each still URL with its last write, so the app can cache across re-signings', async () => {
    const store = makeStore({
      getVideoClipById: vi.fn().mockResolvedValue(makeClip({ skill: 'golf-iron-swing', processing_status: 'complete' })),
      getLatestPoseExtractionSummary: vi.fn().mockResolvedValue({ ...extractionFixture('extraction-1', 'clip-1'), key_frames: { address: 0, top: 10 } }),
      getStorageObjectVersions: vi.fn().mockResolvedValue(new Map([['golf-iron-swing/extraction-1/address.jpg', '42']])),
    });

    const res = await buildServer(store, makeQueue()).inject({ method: 'GET', url: '/v1/attempts/clip-1' });

    const { stillUrls } = res.json();
    expect(stillUrls.address).toMatch(/#v=42$/);
    // No version (object missing, or the migration not applied yet): the URL
    // is served exactly as before rather than with a made-up version.
    expect(stillUrls.top).not.toContain('#v=');
  });
});

describe('GET /v1/attempts', () => {
  it('requires ?skill=', async () => {
    const app = buildServer(makeStore(), makeQueue());
    const res = await app.inject({ method: 'GET', url: '/v1/attempts' });
    expect(res.statusCode).toBe(400);
  });

  /**
   * The history list used to issue 176 Supabase round trips for 21 attempts -
   * a per-attempt extraction lookup, a per-attempt clip lookup, and one
   * `createSignedUrl` per still - and took ~4s. This is the guard that keeps
   * it flat: the SAME number of calls for 30 attempts as for 1.
   *
   * Asserting call COUNTS rather than a duration, because a timing assertion
   * against mocks measures nothing and a timing assertion against Supabase is
   * a flake. The count is the thing that actually regressed.
   */
  it('costs a bounded number of round trips no matter how many attempts come back', async () => {
    function storeForAttemptCount(count: number) {
      const clips = Object.fromEntries(
        Array.from({ length: count }, (_, i) => [`clip-${i}`, makeClip({ id: `clip-${i}`, processing_status: 'complete' })]),
      );
      const extractions = new Map(
        Array.from({ length: count }, (_, i) => [
          `clip-${i}`,
          { ...extractionFixture(`extraction-${i}`, `clip-${i}`), key_frames: { setup: 0, dip: 1, release: 2, followThrough: 3 } },
        ]),
      );
      const evaluations = Array.from({ length: count }, (_, i) => ({
        id: `eval-${i}`, clipId: `clip-${i}`, pose_extraction_id: `extraction-${i}`, reference_band_id: 'band-1',
        previous_evaluation_id: null, diffs: {}, coach_output: null, feedback_text: '', created_at: '2026-08-02T00:00:00Z',
      }));
      return makeStore({
        listAttemptEvaluationsForSkill: vi.fn().mockResolvedValue(evaluations),
        getVideoClipsByIds: vi.fn().mockResolvedValue(new Map(Object.entries(clips))),
        getLatestPoseExtractionSummariesForClips: vi.fn().mockResolvedValue(extractions),
      });
    }

    async function roundTrips(count: number) {
      const store = storeForAttemptCount(count);
      const res = await buildServer(store, makeQueue()).inject({ method: 'GET', url: '/v1/attempts?skill=basketball-free-throw' });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toHaveLength(count);
      return {
        signing: vi.mocked(store.createSignedUrls).mock.calls.length,
        versionLookups: vi.mocked(store.getStorageObjectVersions).mock.calls.length,
        perAttemptClipLookups: vi.mocked(store.getVideoClipById).mock.calls.length,
        perAttemptExtractionLookups: vi.mocked(store.getLatestPoseExtractionSummary).mock.calls.length,
      };
    }

    const one = await roundTrips(1);
    const thirty = await roundTrips(30);

    expect(thirty).toEqual(one);
    // Never one call per attempt, and never one per still.
    expect(thirty.perAttemptClipLookups).toBe(0);
    expect(thirty.perAttemptExtractionLookups).toBe(0);
  });
});

// Regression coverage for a real bug caught in manual testing: buildAttemptView
// used to look up "the latest evaluation for the whole skill" instead of the
// evaluation for THIS attempt's own extraction - correct by coincidence for
// the single newest attempt, silently wrong (null diffs/coachOutput) for
// every older one.
describe('attempt diffs/coachOutput resolve per-extraction, not "latest for skill"', () => {
  it('GET /v1/attempts/:id uses the evaluation for this extraction even when it is not the newest', async () => {
    const extraction = extractionFixture('extraction-1', 'clip-1');
    const evaluation = { id: 'eval-old', pose_extraction_id: 'extraction-1', reference_band_id: 'band-1', previous_evaluation_id: null, diffs: { elbowAngle: 'THIS_ONE' }, coach_output: { source: 'claude' }, feedback_text: 'ok', created_at: '2026-08-01T00:00:00Z' };
    const store = makeStore({
      getVideoClipById: vi.fn().mockResolvedValue(makeClip({ processing_status: 'complete' })),
      getLatestPoseExtractionSummary: vi.fn().mockResolvedValue(extraction),
      getAttemptEvaluationByExtractionId: vi.fn().mockResolvedValue(evaluation),
    });
    const app = buildServer(store, makeQueue());

    const res = await app.inject({ method: 'GET', url: '/v1/attempts/clip-1' });

    expect(res.statusCode).toBe(200);
    expect(res.json().diffs).toEqual({ elbowAngle: 'THIS_ONE' });
    expect(store.getAttemptEvaluationByExtractionId).toHaveBeenCalledWith('extraction-1');
  });

  it('GET /v1/attempts gives each attempt in the list its OWN diffs, not just the newest one\'s', async () => {
    // Two independent clip/extraction/evaluation chains, linked only by the
    // ids a real Supabase row would carry (extraction.clip_id, evaluation.pose_extraction_id) -
    // this is what makes the test actually exercise the join, not just the response shape.
    const extractions: Record<string, ReturnType<typeof extractionFixture>> = {
      'extraction-old': extractionFixture('extraction-old', 'clip-old'),
      'extraction-new': extractionFixture('extraction-new', 'clip-new'),
    };
    const clips: Record<string, VideoClipRow> = {
      'clip-old': makeClip({ id: 'clip-old', processing_status: 'complete' }),
      'clip-new': makeClip({ id: 'clip-new', processing_status: 'complete' }),
    };
    // `clipId` rides along on each row, as the real query's join provides it.
    const evalOld = { id: 'eval-old', clipId: 'clip-old', pose_extraction_id: 'extraction-old', reference_band_id: 'band-1', previous_evaluation_id: null, diffs: { elbowAngle: 'OLD' }, coach_output: { source: 'claude' }, feedback_text: 'old', created_at: '2026-08-01T00:00:00Z' };
    const evalNew = { id: 'eval-new', clipId: 'clip-new', pose_extraction_id: 'extraction-new', reference_band_id: 'band-1', previous_evaluation_id: 'eval-old', diffs: { elbowAngle: 'NEW' }, coach_output: { source: 'claude' }, feedback_text: 'new', created_at: '2026-08-02T00:00:00Z' };

    const store = makeStore({
      listAttemptEvaluationsForSkill: vi.fn().mockResolvedValue([evalNew, evalOld]), // newest first, as the real query returns
      getVideoClipsByIds: vi.fn().mockResolvedValue(new Map(Object.entries(clips))),
      getLatestPoseExtractionSummariesForClips: vi.fn().mockResolvedValue(
        new Map([
          ['clip-old', extractions['extraction-old']],
          ['clip-new', extractions['extraction-new']],
        ]),
      ),
    });
    const app = buildServer(store, makeQueue());

    const res = await app.inject({ method: 'GET', url: '/v1/attempts?skill=basketball-free-throw' });

    expect(res.statusCode).toBe(200);
    const diffs = res.json().map((v: { diffs: unknown }) => v.diffs);
    expect(diffs).toContainEqual({ elbowAngle: 'NEW' });
    expect(diffs).toContainEqual({ elbowAngle: 'OLD' }); // this is the assertion that fails against the old bug
    // Never re-derives per row when the caller already handed over the right evaluation.
    expect(store.getAttemptEvaluationByExtractionId).not.toHaveBeenCalled();
  });
});

describe('hosted submission retries', () => {
  it('returns persisted phases for a completed attempt without analyzing a replay', async () => {
    const store = makeStore({ getVideoClipById: vi.fn().mockResolvedValue(makeClip({processing_status:'complete'})),
      getLatestPoseExtractionSummary: vi.fn().mockResolvedValue({...extractionFixture('saved','clip-1'), key_frames:{release:10}}) });
    const result = await buildServer(store, makeQueue(), {hosted:true}).inject({method:'POST',url:'/v1/attempts/clip-1/submit-extraction',payload:{}});
    expect(result.statusCode).toBe(200);
    expect(result.json().extractionId).toBe('saved');
    expect(Object.keys(result.json().stillUploadUrls)).toEqual(['release']);
    expect(store.updateProcessingStatus).not.toHaveBeenCalled();
  });
  it('cannot invalidate an attempt another request has already queued', async () => {
    vi.mocked(analyzeAttempt).mockReturnValue({valid:false,validity:{valid:false}} as any);
    const store = makeStore({getVideoClipById:vi.fn().mockResolvedValue(makeClip()),
      getReferenceBand:vi.fn().mockResolvedValue({metrics:{}}),
      updateSubmissionFailure:vi.fn().mockResolvedValue(false),
      getLatestPoseExtractionSummary:vi.fn().mockResolvedValue({...extractionFixture('saved','clip-1'),key_frames:{release:10}})});
    const result = await buildServer(store,makeQueue(),{hosted:true}).inject({method:'POST',url:'/v1/attempts/clip-1/submit-extraction',payload:{skill:'basketball-free-throw',landmarks:[]}});
    expect(result.statusCode).toBe(200); expect(result.json().status).toBe('analyzing');
    expect(store.updateProcessingStatus).not.toHaveBeenCalled();
    expect(store.updateSubmissionFailure).toHaveBeenCalledWith('clip-1','invalid',{valid:false});
  });
  it('rejects a skill switch before changing state', async () => {
    const store=makeStore({getVideoClipById:vi.fn().mockResolvedValue(makeClip())});
    const result=await buildServer(store,makeQueue(),{hosted:true}).inject({method:'POST',url:'/v1/attempts/clip-1/submit-extraction',payload:{skill:'golf-iron-swing',landmarks:[]}});
    expect(result.statusCode).toBe(400);expect(store.updateProcessingStatus).not.toHaveBeenCalled();
  });
});

it('atomically persists hosted submissions and signs the persisted phases returned on retry', async () => {
  vi.mocked(analyzeAttempt).mockReturnValue({ valid: true, side: 'right', fps: 30,
    phases: { setup: 1, release: 20 }, metrics: {}, canonicalYawDegrees: 0 } as any);
  const store = makeStore({
    getVideoClipById: vi.fn().mockResolvedValue(makeClip()),
    getReferenceBand: vi.fn().mockResolvedValue({ metrics: {} }),
    submitExtractionAndEnqueue: vi.fn().mockResolvedValue({ id: 'saved', key_frames: { release: 10 } }),
  });
  const queue = makeQueue();
  const response = await buildServer(store, queue, { hosted: true }).inject({ method: 'POST',
    url: '/v1/attempts/clip-1/submit-extraction', payload: { skill: 'basketball-free-throw', landmarks: Array.from({ length: 40 }, (_, index) => realisticFrame(index)) } });
  expect(response.statusCode).toBe(200);
  expect(store.submitExtractionAndEnqueue).toHaveBeenCalledWith(expect.objectContaining({ clipId: 'clip-1' }));
  expect(Object.keys(response.json().stillUploadUrls)).toEqual(['release']);
  expect(queue.send).not.toHaveBeenCalled();
  expect(store.createPoseExtraction).not.toHaveBeenCalled();
});

it('signs reviewed forehand stills from the same versioned presentation as its landmarks', async () => {
  const extractionId = '65b1c2c5-e42d-44e7-b3a0-1c310e77c809';
  const store = makeStore({
    getVideoClipById: vi.fn().mockResolvedValue(makeClip({ skill: 'tennis-forehand' })),
    getVideoClipByLabel: vi.fn().mockResolvedValue(makeClip({ id: 'reference', role: 'reference', skill: 'tennis-forehand' })),
    getLatestPoseExtractionSummary: vi.fn().mockImplementation(async id => id === 'reference' ? { id: extractionId, key_frames: { ready: 8, backswingTop: 20, contact: 213, finish: 219 } } : null),
  });
  const app = buildServer(store, makeQueue());
  const response = await app.inject({ method: 'GET', url: '/v1/attempts/clip-1' });
  expect(response.statusCode).toBe(200);
  for (const phase of ['ready', 'backswingTop', 'contact', 'finish']) {
    expect(response.json().reference.stillUrls[phase]).toContain(`${extractionId}-review-v1/${phase}.jpg`);
  }
  await app.close();
});

it('mints clean companion uploads only for the owned extraction and resolved phases',async()=>{
 const store=makeStore({getVideoClipById:vi.fn().mockResolvedValue(makeClip()),getLatestPoseExtractionSummary:vi.fn().mockResolvedValue({...extractionFixture('extraction-1','clip-1'),key_frames:{setup:0,release:2}})});
 const app=buildServer(store,makeQueue());
 const result=await app.inject({method:'POST',url:'/v1/attempts/clip-1/still-upload-urls?clean=1'});
 expect(result.statusCode).toBe(200);expect(Object.keys(result.json().cleanStillUploadUrls)).toEqual(['setup','release']);
 expect(store.createSignedUploadUrl).toHaveBeenCalledWith('rendered-frames','basketball-free-throw/extraction-1/release.clean.jpg',{upsert:true});await app.close();
});

it('forwards tracker object observations unchanged into attempt analysis', async () => {
  const { analyzeAndPersistAttempt } = await import('../src/attemptSubmission');
  vi.mocked(analyzeAttempt).mockReturnValue({ valid: false, validity: { valid: false } } as never);
  const objects = { ball: [{ center: [0.3, 0.4] as [number, number], box: [0.2, 0.3, 0.2, 0.2] as [number, number, number, number], confidence: 0.8 }] };
  const store = makeStore({
    getReferenceBand: vi.fn().mockResolvedValue({ metrics: {} }),
    updateSubmissionFailure: vi.fn().mockResolvedValue(true),
  });
  await analyzeAndPersistAttempt({ store, queue: makeQueue(), clip: makeClip(),
    skill: 'basketball-free-throw', tracks: { body: [realisticFrame(0)] as never, objects },
    extractionSource: 'gpu_server', tracksPath: 'test.tracks.json.gz', hosted: true });
  expect(vi.mocked(analyzeAttempt).mock.calls.at(-1)![4]!.objects).toBe(objects);
});
