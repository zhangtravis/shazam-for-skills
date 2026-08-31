import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseStore } from 'supabase-client';
import { renderKeyFrameStills } from 'scripts/renderKeyFrameStills.ts';
import { processRenderStillsJob } from '../src/mocapWorker';

// Repurposed under docs/decisions/0015-on-device-ios-extraction.md: this
// worker no longer extracts (on-device now does that, submitted via
// POST /v1/attempts/:id/submit-extraction) - it only renders base stills
// from an already-persisted pose_extractions row, downloading the app's
// on-device-extracted per-phase stills instead of a video. Mocked so tests
// exercise CONTROL FLOW only - rendering itself has its own test suite.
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

  it('downloads the four per-phase stills and renders base stills from the already-persisted extraction', async () => {
    const store = makeStore();

    await processRenderStillsJob(deps(store), job);

    expect(store.downloadObject).toHaveBeenCalledTimes(4);
    expect(store.downloadObject).toHaveBeenCalledWith('attempt-stills', 'basketball-free-throw/clip-1/setup.jpg');
    expect(renderKeyFrameStills).toHaveBeenCalledWith(
      expect.objectContaining({
        extractionId: 'extraction-1',
        side: 'right',
        source: expect.objectContaining({ kind: 'perPhase' }),
      }),
    );
  });

  // The five-hardcoded-arrays regression: this worker used to download
  // basketball's four still paths for EVERY skill, so a golf attempt got
  // four 404s and rendered nothing.
  it("downloads the per-phase stills named by the extraction's own key_frames, not a fixed basketball four", async () => {
    const store = makeStore({
      getVideoClipById: vi.fn().mockResolvedValue({
        id: 'clip-1', skill: 'golf-iron-swing', role: 'attempt', label: null,
        storage_path: 'golf-iron-swing/attempt/1.mov', user_id: null, session_id: null,
        processing_status: 'analyzing', processing_error: null, created_at: '',
      }),
      getLatestPoseExtraction: vi.fn().mockResolvedValue({
        id: 'extraction-1', clip_id: 'clip-1', fps: 30, canonical_yaw_degrees: 0,
        shooting_side: 'right', side_corrected: false,
        key_frames: { address: 0, top: 10, impact: 20, finish: 30 },
        features: {}, landmarks: [], dtw_confidence: null, extraction_source: 'ios_ondevice', created_at: '',
      }),
    });

    await processRenderStillsJob(deps(store), { clipId: 'clip-1', skill: 'golf-iron-swing' });

    const downloadedPaths = vi.mocked(store.downloadObject).mock.calls.map((call) => call[1]);
    expect(downloadedPaths.sort()).toEqual([
      'golf-iron-swing/clip-1/address.jpg',
      'golf-iron-swing/clip-1/finish.jpg',
      'golf-iron-swing/clip-1/impact.jpg',
      'golf-iron-swing/clip-1/top.jpg',
    ]);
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
    vi.mocked(renderKeyFrameStills).mockRejectedValueOnce(new Error('render exploded'));
    const store = makeStore();

    await expect(processRenderStillsJob(deps(store), job)).resolves.toBeUndefined();
  });

  it('still renders whichever phases downloaded successfully when one still is missing', async () => {
    const store = makeStore({
      downloadObject: vi.fn().mockImplementation((_bucket: string, objectPath: string) => {
        if (objectPath.includes('dip')) return Promise.reject(new Error('not found'));
        return Promise.resolve(new ArrayBuffer(0));
      }),
    });

    await processRenderStillsJob(deps(store), job);

    const call = vi.mocked(renderKeyFrameStills).mock.calls.at(-1)![0];
    expect(call.source.kind).toBe('perPhase');
    if (call.source.kind !== 'perPhase') return;
    expect(call.source.stillPaths.setup).toBeDefined();
    expect(call.source.stillPaths.dip).toBeUndefined();
  });
});
