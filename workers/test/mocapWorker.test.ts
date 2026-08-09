import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseStore } from 'supabase-client';
import { renderKeyFrameStills } from 'scripts/renderKeyFrameStills.ts';
import { processRenderStillsJob } from '../src/mocapWorker';

// Repurposed under docs/decisions/0015-on-device-ios-extraction.md: this
// worker no longer extracts (on-device now does that, submitted via
// POST /v1/attempts/:id/submit-extraction) - it only renders base stills
// from an already-persisted pose_extractions row. Mocked so tests exercise
// CONTROL FLOW only - rendering itself has its own test suite.
vi.mock('scripts/renderKeyFrameStills.ts', () => ({ renderKeyFrameStills: vi.fn().mockResolvedValue(undefined) }));
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return { ...actual, writeFileSync: vi.fn(), rmSync: vi.fn(), mkdirSync: actual.mkdirSync };
});

function makeStore(overrides: Partial<Record<keyof SupabaseStore, unknown>> = {}): SupabaseStore {
  return {
    getVideoClipById: vi.fn().mockResolvedValue({
      id: 'clip-1', skill: 'basketball-free-throw', role: 'attempt', label: null,
      storage_path: 'basketball-free-throw/attempt/1.mov', user_id: null, session_id: null,
      processing_status: 'analyzing', processing_error: null, created_at: '',
    }),
    downloadObject: vi.fn().mockResolvedValue(new ArrayBuffer(0)),
    getLatestPoseExtraction: vi.fn().mockResolvedValue({
      id: 'extraction-1', clip_id: 'clip-1', fps: 24, canonical_yaw_degrees: 0,
      shooting_side: 'right', side_corrected: false,
      key_frames: { setup: 0, dip: 1, release: 2, followThrough: 3 },
      features: {}, landmarks: [], dtw_confidence: null, extraction_source: 'ios_ondevice', created_at: '',
    }),
    ...overrides,
  } as unknown as SupabaseStore;
}

const job = { clipId: 'clip-1', skill: 'basketball-free-throw' };
const deps = (store: SupabaseStore) => ({ store });

describe('processRenderStillsJob', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('downloads the video and renders base stills from the already-persisted extraction', async () => {
    const store = makeStore();

    await processRenderStillsJob(deps(store), job);

    expect(store.downloadObject).toHaveBeenCalled();
    expect(renderKeyFrameStills).toHaveBeenCalledWith(
      expect.objectContaining({ extractionId: 'extraction-1', side: 'right', fps: 24 }),
    );
  });

  it('does nothing when the clip itself is missing - not this job\'s attempt to fail', async () => {
    const store = makeStore({ getVideoClipById: vi.fn().mockResolvedValue(null) });

    await processRenderStillsJob(deps(store), job);

    expect(renderKeyFrameStills).not.toHaveBeenCalled();
  });

  it('skips (does not throw) when no pose_extractions row exists yet - on-device submission may still be in flight', async () => {
    const store = makeStore({ getLatestPoseExtraction: vi.fn().mockResolvedValue(null) });

    await expect(processRenderStillsJob(deps(store), job)).resolves.toBeUndefined();
    expect(renderKeyFrameStills).not.toHaveBeenCalled();
  });

  it('logs but does not throw when rendering fails - a missing still must not be treated as a failed attempt', async () => {
    vi.mocked(renderKeyFrameStills).mockRejectedValueOnce(new Error('ffmpeg exploded'));
    const store = makeStore();

    await expect(processRenderStillsJob(deps(store), job)).resolves.toBeUndefined();
  });

  it('uses the clip storage_path\'s real extension, not an assumed .mp4, for the temp download path', async () => {
    const store = makeStore();

    await processRenderStillsJob(deps(store), job);

    expect(vi.mocked(renderKeyFrameStills).mock.calls.at(-1)![0].videoPath).toContain('clip-1.mov');
  });
});
