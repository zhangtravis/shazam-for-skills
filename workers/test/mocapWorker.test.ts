import { describe, expect, it, vi } from 'vitest';
import type { SupabaseStore, QueueStore } from 'supabase-client';
import { analyzeAttempt } from 'pipeline';
import { extractClipLandmarks } from 'scripts/pythonExtraction.ts';
import { probeVideo } from 'scripts/probeVideo.ts';
import { renderKeyFrameStills } from 'scripts/renderKeyFrameStills.ts';
import { processExtractJob } from '../src/mocapWorker';

// Mocked so tests exercise CONTROL FLOW only (does a failure anywhere get
// recorded as processing_status='error', does an invalid clip get marked
// 'invalid' rather than 'error') - the pipeline math and rendering already
// have their own test suites.
vi.mock('pipeline', async (importOriginal) => ({ ...(await importOriginal<object>()), analyzeAttempt: vi.fn() }));
vi.mock('scripts/pythonExtraction.ts', () => ({
  extractClipLandmarks: vi.fn().mockResolvedValue({ frames: [], width: 720, height: 1280, fps: 24, frameCount: 0 }),
  isExtractorInstalled: vi.fn().mockReturnValue(true),
  MISSING_VENV_MESSAGE: 'venv missing',
}));
vi.mock('scripts/probeVideo.ts', () => ({ probeVideo: vi.fn().mockResolvedValue({ fps: 24, frameCount: 1, width: 720, height: 1280, durationSeconds: 1 }) }));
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
      processing_status: 'processing', processing_error: null, created_at: '',
    }),
    downloadObject: vi.fn().mockResolvedValue(new ArrayBuffer(0)),
    getReferenceBand: vi.fn().mockResolvedValue({ id: 'band-1', skill: 'basketball-free-throw', metrics: {}, source_extraction_ids: [], updated_at: '' }),
    createPoseExtraction: vi.fn().mockResolvedValue({ id: 'extraction-1' }),
    updateProcessingStatus: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  } as unknown as SupabaseStore;
}

function makeQueue(overrides: Partial<Record<keyof QueueStore, unknown>> = {}): QueueStore {
  return { send: vi.fn().mockResolvedValue(1), ...overrides } as unknown as QueueStore;
}

const job = { clipId: 'clip-1', skill: 'basketball-free-throw' };
const deps = (store: SupabaseStore, queue: QueueStore) => ({ store, queue });

describe('processExtractJob', () => {
  it('on a valid attempt: persists the extraction, renders base stills, marks analyzing, and hands off to evaluate_jobs', async () => {
    vi.mocked(analyzeAttempt).mockReturnValue({
      valid: true, side: 'right', fps: 24, phases: { setup: 0, dip: 1, release: 2, followThrough: 3 },
      features: [], metrics: {} as never, canonicalYawDegrees: 0, diffs: {} as never,
    });
    const store = makeStore();
    const queue = makeQueue();

    await processExtractJob(deps(store, queue), job);

    expect(store.createPoseExtraction).toHaveBeenCalled();
    expect(renderKeyFrameStills).toHaveBeenCalled();
    expect(store.updateProcessingStatus).toHaveBeenCalledWith('clip-1', 'analyzing');
    expect(queue.send).toHaveBeenCalledWith('evaluate_jobs', { extractionId: 'extraction-1', clipId: 'clip-1', skill: 'basketball-free-throw' });
  });

  it('on an invalid attempt: marks invalid with the validity reason, does NOT enqueue evaluate_jobs', async () => {
    vi.mocked(analyzeAttempt).mockReturnValue({
      valid: false,
      validity: { valid: false, failure: 'insufficient_wrist_travel', message: 'no shot detected', detectionRate: 1, wristTravelBodyFractions: 0.1 },
    });
    const store = makeStore();
    const queue = makeQueue();

    await processExtractJob(deps(store, queue), job);

    expect(store.createPoseExtraction).not.toHaveBeenCalled();
    expect(queue.send).not.toHaveBeenCalled();
    expect(store.updateProcessingStatus).toHaveBeenCalledWith(
      'clip-1',
      'invalid',
      expect.objectContaining({ failure: 'insufficient_wrist_travel' }),
    );
  });

  it('marks the attempt errored, not stuck, when there is no reference band', async () => {
    const store = makeStore({ getReferenceBand: vi.fn().mockResolvedValue(null) });
    const queue = makeQueue();

    await processExtractJob(deps(store, queue), job);

    expect(store.updateProcessingStatus).toHaveBeenCalledWith('clip-1', 'error', expect.stringContaining('no reference_bands row'));
    expect(queue.send).not.toHaveBeenCalled();
  });

  it('marks the attempt errored when the extractor throws', async () => {
    vi.mocked(extractClipLandmarks).mockRejectedValueOnce(new Error('extract_poses.py failed:\nerror: cannot open video'));
    const store = makeStore();
    const queue = makeQueue();

    await processExtractJob(deps(store, queue), job);

    expect(store.updateProcessingStatus).toHaveBeenCalledWith('clip-1', 'error', expect.stringContaining('cannot open video'));
  });

  it('does nothing when the clip itself is missing - not this job\'s attempt to fail', async () => {
    const store = makeStore({ getVideoClipById: vi.fn().mockResolvedValue(null) });
    const queue = makeQueue();

    await processExtractJob(deps(store, queue), job);

    expect(store.updateProcessingStatus).not.toHaveBeenCalled();
  });

  it('uses the clip storage_path\'s real extension, not an assumed .mp4, for the temp file it hands the extractor', async () => {
    vi.mocked(analyzeAttempt).mockReturnValue({
      valid: true, side: 'right', fps: 24, phases: { setup: 0, dip: 1, release: 2, followThrough: 3 },
      features: [], metrics: {} as never, canonicalYawDegrees: 0, diffs: {} as never,
    });
    const store = makeStore({
      getVideoClipById: vi.fn().mockResolvedValue({
        id: 'clip-1', skill: 'basketball-free-throw', role: 'attempt', label: null,
        storage_path: 'basketball-free-throw/attempt/1.mov', user_id: null, session_id: null,
        processing_status: 'processing', processing_error: null, created_at: '',
      }),
    });
    const queue = makeQueue();

    await processExtractJob(deps(store, queue), job);

    expect(vi.mocked(extractClipLandmarks).mock.calls[0][0]).toContain('clip-1.mov');
    expect(vi.mocked(probeVideo).mock.calls[0][0]).toContain('clip-1.mov');
  });

  it('hands the extractor ffprobe\'s fps rather than letting it fall back to OpenCV\'s', async () => {
    // ffprobe stays the frame-rate authority across the WASM -> native swap
    // (probeVideo.ts calls it ground truth), so the pose engine is the only
    // variable that changed. Two extractors that disagree about a clip's fps
    // assign different timestamps to the same frame index, and every phase
    // index downstream is then measuring a different instant.
    vi.mocked(analyzeAttempt).mockReturnValue({
      valid: true, side: 'right', fps: 24, phases: { setup: 0, dip: 1, release: 2, followThrough: 3 },
      features: [], metrics: {} as never, canonicalYawDegrees: 0, diffs: {} as never,
    });
    vi.mocked(probeVideo).mockResolvedValueOnce({ fps: 23.976, frameCount: 240, width: 720, height: 1280, durationSeconds: 10 });

    await processExtractJob(deps(makeStore(), makeQueue()), job);

    // .at(-1), not [0]: mocks aren't cleared between tests in this file, so
    // [0] is the first test's call, not this one's.
    expect(vi.mocked(extractClipLandmarks).mock.calls.at(-1)![1]).toMatchObject({ fps: 23.976 });
  });
});
