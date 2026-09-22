import { describe, expect, it, vi } from 'vitest';
import type { SupabaseStore, QueueStore, VideoClipRow, PoseExtractionSummary } from 'supabase-client';
import { buildServer } from '../src/server';

function makeAttemptClip(overrides: Partial<VideoClipRow> = {}): VideoClipRow {
  return {
    id: 'attempt-1',
    skill: 'tennis-forehand',
    role: 'attempt',
    label: null,
    storage_path: 'tennis-forehand/attempt/attempt-1.mp4',
    user_id: 'user-1',
    session_id: null,
    processing_status: 'complete',
    processing_error: null,
    source: 'real',
    generation: null,
    created_at: '2026-09-17T00:00:00Z',
    ...overrides,
  } as VideoClipRow;
}

function makeSummary(overrides: Partial<PoseExtractionSummary> = {}): PoseExtractionSummary {
  return {
    id: 'extraction-9',
    clip_id: 'attempt-1',
    fps: 30,
    canonical_yaw_degrees: 0,
    shooting_side: 'right',
    side_corrected: false,
    key_frames: { ready: 3, contact: 20 },
    features: {},
    dtw_confidence: null,
    extraction_source: 'ios_ondevice',
    created_at: '2026-09-17T00:00:00Z',
    ...overrides,
  } as PoseExtractionSummary;
}

function makeStore(overrides: Partial<Record<keyof SupabaseStore, unknown>> = {}): SupabaseStore {
  return {
    getVideoClipById: vi.fn(async () => makeAttemptClip()),
    getLatestPoseExtractionSummary: vi.fn(async () => makeSummary()),
    getImageLandmarksAtFrames: vi.fn(async () => ({
      ready: [[0.1, 0.2, 0, 1], [0.3, 0.4, 0, 0.9]],
      contact: [[0.5, 0.6, 0, 1]],
    })),
    ...overrides,
  } as unknown as SupabaseStore;
}

const queue = {} as QueueStore;

describe('GET /v1/attempts/:id/frames', () => {
  it("returns the attempt's own side and key-frame [x, y] landmarks", async () => {
    const store = makeStore();
    const app = buildServer(store, queue);
    const res = await app.inject({ method: 'GET', url: '/v1/attempts/attempt-1/frames' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ side: 'right', frames: { ready: [[0.1, 0.2], [0.3, 0.4]], contact: [[0.5, 0.6]] } });
    // Only the key frames are sliced, never the whole landmarks column.
    expect(store.getImageLandmarksAtFrames).toHaveBeenCalledWith('extraction-9', { ready: 3, contact: 20 });
  });

  it('skips a key frame with no detection instead of inventing a body', async () => {
    const app = buildServer(makeStore({ getImageLandmarksAtFrames: vi.fn(async () => ({ ready: null, contact: [[0.5, 0.6, 0, 1]] })) }), queue);
    const res = await app.inject({ method: 'GET', url: '/v1/attempts/attempt-1/frames' });
    expect(res.json().frames).toEqual({ contact: [[0.5, 0.6]] });
  });

  it("404s on another user's attempt (the scoped store cannot see it)", async () => {
    const app = buildServer(makeStore({ getVideoClipById: vi.fn(async () => null) }), queue);
    const res = await app.inject({ method: 'GET', url: '/v1/attempts/someone-else/frames' });
    expect(res.statusCode).toBe(404);
  });

  it('404s on a reference clip id - this route serves attempts only', async () => {
    const app = buildServer(makeStore({ getVideoClipById: vi.fn(async () => makeAttemptClip({ role: 'reference' })) }), queue);
    const res = await app.inject({ method: 'GET', url: '/v1/attempts/ref-1/frames' });
    expect(res.statusCode).toBe(404);
  });

  it('404s before extraction lands, and when no side was recorded', async () => {
    const noExtraction = buildServer(makeStore({ getLatestPoseExtractionSummary: vi.fn(async () => null) }), queue);
    expect((await noExtraction.inject({ method: 'GET', url: '/v1/attempts/attempt-1/frames' })).statusCode).toBe(404);
    const noSide = buildServer(makeStore({ getLatestPoseExtractionSummary: vi.fn(async () => makeSummary({ shooting_side: null })) }), queue);
    expect((await noSide.inject({ method: 'GET', url: '/v1/attempts/attempt-1/frames' })).statusCode).toBe(404);
  });
});

it('opt-in comparison adds clean URLs and visibility after the ownership lookup', async () => {
  const path='tennis-forehand/extraction-9/contact.clean.jpg';
  const store=makeStore({getStorageObjectVersions:vi.fn(async()=>new Map([[path,'version']])),createSignedUrls:vi.fn(async()=>new Map([[path,'signed']]))});
  const app=buildServer(store,queue);
  const result=await app.inject({method:'GET',url:'/v1/attempts/attempt-1/frames?comparison=1'});
  expect(result.statusCode).toBe(200);
  expect(result.json().visibility).toEqual({ready:[1,.9],contact:[1]});
  expect(result.json().cleanStillUrls).toEqual({ready:null,contact:'signed#v=version'});
  await app.close();
});
it('never signs clean images when the attempt is inaccessible', async () => {
 const sign=vi.fn();const store=makeStore({getVideoClipById:vi.fn(async()=>null),createSignedUrls:sign});
 const app=buildServer(store,queue);expect((await app.inject({method:'GET',url:'/v1/attempts/attempt-1/frames?comparison=1'})).statusCode).toBe(404);expect(sign).not.toHaveBeenCalled();await app.close();
});
