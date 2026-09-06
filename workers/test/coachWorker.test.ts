import { describe, expect, it, vi } from 'vitest';
import type { SupabaseStore } from 'supabase-client';
import { generateFeedback } from 'coach';
import { renderKeyFrameStills } from 'scripts/renderKeyFrameStills.ts';
import { downloadRawStills, processEvaluateJob } from '../src/coachWorker';

// Mocked so tests never touch the filesystem, a real Claude call, or ffmpeg-
// based rendering - this test is about the CONTROL FLOW (does a failure
// anywhere get recorded as processing_status='error'), not the rendering
// or coaching logic themselves, which already have their own test suites.
// vi.mock is hoisted above these imports by vitest, so the static imports
// above already resolve to the mocked versions - no top-level await needed.
vi.mock('coach', () => ({ generateFeedback: vi.fn() }));
vi.mock('scripts/renderKeyFrameStills.ts', () => ({ renderKeyFrameStills: vi.fn().mockResolvedValue(undefined) }));
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return { ...actual, writeFileSync: vi.fn(), rmSync: vi.fn(), mkdirSync: actual.mkdirSync };
});

function makeExtraction() {
  return {
    id: 'extraction-1',
    clip_id: 'clip-1',
    fps: 24,
    canonical_yaw_degrees: 0,
    shooting_side: 'right' as const,
    side_corrected: false,
    key_frames: { setup: 0, dip: 1, release: 2, followThrough: 3 },
    features: {},
    landmarks: [],
    dtw_confidence: null,
    created_at: '2026-08-02T00:00:00Z',
  };
}

function makeStore(overrides: Partial<Record<keyof SupabaseStore, unknown>> = {}): SupabaseStore {
  return {
    getPoseExtractionById: vi.fn().mockResolvedValue(makeExtraction()),
    getReferenceBand: vi.fn().mockResolvedValue({ id: 'band-1', skill: 'basketball-free-throw', metrics: {}, source_extraction_ids: [], updated_at: '' }),
    getLatestAttemptEvaluationForSkill: vi.fn().mockResolvedValue(null),
    createAttemptEvaluation: vi.fn().mockResolvedValue({ id: 'eval-1' }),
    getVideoClipById: vi.fn().mockResolvedValue({
      id: 'clip-1', skill: 'basketball-free-throw', role: 'attempt', label: null,
      storage_path: 'basketball-free-throw/attempt/1.mov', user_id: null, session_id: null,
      processing_status: 'analyzing', processing_error: null, created_at: '',
    }),
    downloadObject: vi.fn().mockResolvedValue(new ArrayBuffer(0)),
    deleteObject: vi.fn().mockResolvedValue(undefined),
    updateProcessingStatus: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  } as unknown as SupabaseStore;
}

const job = { extractionId: 'extraction-1', clipId: 'clip-1', skill: 'basketball-free-throw' };

describe('processEvaluateJob', () => {
  it('marks the attempt complete on success', async () => {
    vi.mocked(generateFeedback).mockResolvedValue({
      source: 'claude', perPhaseFeedback: {}, overallFeedback: 'good', drillNames: [], progressNote: null,
    });
    const store = makeStore();

    await processEvaluateJob(store, job);

    expect(store.createAttemptEvaluation).toHaveBeenCalled();
    expect(store.updateProcessingStatus).toHaveBeenCalledWith('clip-1', 'complete');
  });

  // The regression this worker's cleanup loop caused, proven against clip
  // 0163728f on 2026-09-05 with pgmq archive timestamps: evaluate_jobs is
  // enqueued by POST /submit-extraction, BEFORE the app is even handed the
  // upload URLs, while render_stills_jobs is enqueued by POST /submit, after
  // the uploads land. So this worker regularly finishes first and deleted
  // the four raw stills roughly a second after the phone finished uploading
  // them - mocapWorker then had nothing to render and the attempt ended with
  // no stills at all. Neither worker can know the other is done, so neither
  // may delete: cleanup belongs to a separate sweep (issue #43).
  it('never deletes the raw per-phase stills - mocapWorker may not have read them yet', async () => {
    vi.mocked(generateFeedback).mockResolvedValue({
      source: 'claude', perPhaseFeedback: {}, overallFeedback: 'good', drillNames: [], progressNote: null,
    });
    const store = makeStore();

    await processEvaluateJob(store, job);

    expect(store.updateProcessingStatus).toHaveBeenCalledWith('clip-1', 'complete');
    expect(store.deleteObject).not.toHaveBeenCalled();
  });

  // The five-hardcoded-arrays regression, pass 2: the raw-still download
  // used basketball's four phase names for EVERY skill, so a golf attempt
  // downloaded four 404s and rendered no callouts at all.
  it("downloads the phases the extraction resolved, not a fixed basketball four", async () => {
    vi.mocked(generateFeedback).mockResolvedValue({
      source: 'claude', perPhaseFeedback: {}, overallFeedback: 'good', drillNames: [], progressNote: null,
    });
    const store = makeStore({
      getPoseExtractionById: vi.fn().mockResolvedValue({
        ...makeExtraction(),
        key_frames: { address: 0, top: 10, impact: 20, finish: 30 },
      }),
      getReferenceBand: vi.fn().mockResolvedValue({ id: 'band-1', skill: 'golf-iron-swing', metrics: {}, source_extraction_ids: [], updated_at: '' }),
    });

    await processEvaluateJob(store, { extractionId: 'extraction-1', clipId: 'clip-1', skill: 'golf-iron-swing' });

    const downloadedPaths = vi.mocked(store.downloadObject).mock.calls.map((call) => call[1]);
    expect(downloadedPaths.sort()).toEqual([
      'golf-iron-swing/clip-1/address.jpg',
      'golf-iron-swing/clip-1/finish.jpg',
      'golf-iron-swing/clip-1/impact.jpg',
      'golf-iron-swing/clip-1/top.jpg',
    ]);
  });

  // The actual regression: this file originally only wrapped the pass-2
  // render step in try/catch. A failure anywhere else (here: the Claude
  // call) propagated all the way out to runQueueLoop's generic catch, which
  // only logs - video_clips.processing_status stayed on mocapWorker's
  // 'analyzing' forever, and the app's poller would spin indefinitely with
  // no error ever surfaced.
  it('marks the attempt as errored, not stuck, when generateFeedback throws', async () => {
    vi.mocked(generateFeedback).mockRejectedValue(new Error('Claude API down'));
    const store = makeStore();

    await processEvaluateJob(store, job);

    expect(store.createAttemptEvaluation).not.toHaveBeenCalled();
    expect(store.updateProcessingStatus).toHaveBeenCalledWith('clip-1', 'error', 'Claude API down');
    expect(store.updateProcessingStatus).not.toHaveBeenCalledWith('clip-1', 'analyzing');
  });

  it('marks the attempt as errored when there is no reference band', async () => {
    const store = makeStore({ getReferenceBand: vi.fn().mockResolvedValue(null) });

    await processEvaluateJob(store, job);

    expect(store.updateProcessingStatus).toHaveBeenCalledWith(
      'clip-1',
      'error',
      expect.stringContaining('no reference_bands row'),
    );
  });

  it('marks the attempt as errored when the pass-2 render step throws', async () => {
    vi.mocked(generateFeedback).mockResolvedValue({
      source: 'claude', perPhaseFeedback: {}, overallFeedback: 'good', drillNames: [], progressNote: null,
    });
    vi.mocked(renderKeyFrameStills).mockRejectedValueOnce(new Error('ffmpeg exploded'));
    const store = makeStore();

    await processEvaluateJob(store, job);

    expect(store.updateProcessingStatus).toHaveBeenCalledWith('clip-1', 'error', 'ffmpeg exploded');
  });

  it('does nothing (not even an error status) when the extraction itself is missing - not this job\'s attempt to fail', async () => {
    const store = makeStore({ getPoseExtractionById: vi.fn().mockResolvedValue(null) });

    await processEvaluateJob(store, job);

    expect(store.updateProcessingStatus).not.toHaveBeenCalled();
  });
});

// evaluate_jobs is enqueued by POST /submit-extraction, which returns the
// upload URLs in the SAME response - so at the instant this worker picks a
// job up, the phone has not begun uploading and a first download attempt is
// guaranteed to 404. Without the retry below, pass-2 flaw callouts could
// never render on any attempt, which is exactly what production showed.
describe('downloadRawStills', () => {
  it('retries a still that is not in Storage yet - the phone is still uploading it', async () => {
    const bytes = new ArrayBuffer(8);
    const downloadObject = vi
      .fn()
      .mockRejectedValueOnce(new Error('Object not found'))
      .mockRejectedValueOnce(new Error('Object not found'))
      .mockResolvedValue(bytes);
    const store = makeStore({ downloadObject });

    const paths = await downloadRawStills(store, 'golf-iron-swing', 'clip-1', ['address'], { waitMs: 1_000, pollMs: 1 });

    expect(paths.address).toContain('clip-1_address_pass2.jpg');
    expect(downloadObject).toHaveBeenCalledTimes(3);
  });

  it('gives up on a phase once the wait window closes, without failing the others', async () => {
    const downloadObject = vi.fn().mockImplementation((_bucket: string, objectPath: string) =>
      objectPath.endsWith('top.jpg') ? Promise.reject(new Error('Object not found')) : Promise.resolve(new ArrayBuffer(8)),
    );
    const store = makeStore({ downloadObject });

    const paths = await downloadRawStills(store, 'golf-iron-swing', 'clip-1', ['address', 'top'], { waitMs: 10, pollMs: 1 });

    expect(paths.address).toBeDefined();
    expect(paths.top).toBeUndefined();
  });
});
