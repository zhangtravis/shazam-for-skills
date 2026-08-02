import { describe, expect, it, vi } from 'vitest';
import type { SupabaseStore, QueueStore, VideoClipRow } from 'supabase-client';
import { buildServer } from '../src/server';

function makeClip(overrides: Partial<VideoClipRow> = {}): VideoClipRow {
  return {
    id: 'clip-1',
    skill: 'basketball-free-throw',
    role: 'attempt',
    label: null,
    storage_path: 'basketball-free-throw/attempt/123.mp4',
    user_id: null,
    session_id: null,
    processing_status: 'pending',
    processing_error: null,
    created_at: '2026-08-02T00:00:00Z',
    ...overrides,
  };
}

/** Minimal fake satisfying only the methods these routes actually call -
 * same pragmatic style as coach/test/fixtures.ts's fake CoachClient. */
function makeStore(overrides: Partial<Record<keyof SupabaseStore, unknown>> = {}): SupabaseStore {
  return {
    createVideoClip: vi.fn().mockResolvedValue(makeClip()),
    createSignedUploadUrl: vi.fn().mockResolvedValue('https://example.supabase.co/upload?token=abc'),
    getVideoClipById: vi.fn().mockResolvedValue(null),
    updateProcessingStatus: vi.fn().mockResolvedValue(undefined),
    getPrimaryReferenceClip: vi.fn().mockResolvedValue(null),
    getLatestPoseExtraction: vi.fn().mockResolvedValue(null),
    getLatestAttemptEvaluationForSkill: vi.fn().mockResolvedValue(null),
    listAttemptEvaluationsForSkill: vi.fn().mockResolvedValue([]),
    listSkills: vi.fn().mockResolvedValue(['basketball-free-throw']),
    getReferenceBand: vi.fn().mockResolvedValue(null),
    getVideoClips: vi.fn().mockResolvedValue([]),
    ...overrides,
  } as unknown as SupabaseStore;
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
  it('creates a pending video_clips row and returns a signed upload URL', async () => {
    const store = makeStore();
    const app = buildServer(store, makeQueue());

    const res = await app.inject({ method: 'POST', url: '/v1/attempts', payload: { skill: 'basketball-free-throw' } });

    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.attemptId).toBe('clip-1');
    expect(body.uploadUrl).toContain('token=');
    expect(store.createVideoClip).toHaveBeenCalledWith(
      expect.objectContaining({ skill: 'basketball-free-throw', role: 'attempt', processingStatus: 'pending' }),
    );
  });

  it('rejects a missing skill', async () => {
    const app = buildServer(makeStore(), makeQueue());
    const res = await app.inject({ method: 'POST', url: '/v1/attempts', payload: {} });
    expect(res.statusCode).toBe(400);
  });
});

describe('POST /v1/attempts/:id/submit', () => {
  it('404s for an attempt that does not exist', async () => {
    const app = buildServer(makeStore({ getVideoClipById: vi.fn().mockResolvedValue(null) }), makeQueue());
    const res = await app.inject({ method: 'POST', url: '/v1/attempts/missing/submit' });
    expect(res.statusCode).toBe(404);
  });

  it('marks processing and enqueues extract_jobs', async () => {
    const store = makeStore({ getVideoClipById: vi.fn().mockResolvedValue(makeClip()) });
    const queue = makeQueue();
    const app = buildServer(store, queue);

    const res = await app.inject({ method: 'POST', url: '/v1/attempts/clip-1/submit' });

    expect(res.statusCode).toBe(200);
    expect(store.updateProcessingStatus).toHaveBeenCalledWith('clip-1', 'processing');
    expect(queue.send).toHaveBeenCalledWith('extract_jobs', { clipId: 'clip-1', skill: 'basketball-free-throw' });
  });

  it('will not enqueue a reference clip - only role=attempt rows are valid targets', async () => {
    const store = makeStore({ getVideoClipById: vi.fn().mockResolvedValue(makeClip({ role: 'reference' })) });
    const queue = makeQueue();
    const app = buildServer(store, queue);

    const res = await app.inject({ method: 'POST', url: '/v1/attempts/clip-1/submit' });

    expect(res.statusCode).toBe(404);
    expect(queue.send).not.toHaveBeenCalled();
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
});

describe('GET /v1/attempts', () => {
  it('requires ?skill=', async () => {
    const app = buildServer(makeStore(), makeQueue());
    const res = await app.inject({ method: 'GET', url: '/v1/attempts' });
    expect(res.statusCode).toBe(400);
  });
});
