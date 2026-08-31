import { describe, expect, it, vi } from 'vitest';
import type { SupabaseStore } from 'supabase-client';
import { generateFeedback } from 'coach';
import { renderKeyFrameStills } from 'scripts/renderKeyFrameStills.ts';
import { processEvaluateJob } from '../src/coachWorker';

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

  // ADR 0015: the raw per-phase stills are scratch once an attempt
  // completes - the rendered versions persist separately in rendered-frames,
  // and the user's own recording never left the device in the first place.
  it('deletes the raw per-phase stills from attempt-stills after marking the attempt complete', async () => {
    vi.mocked(generateFeedback).mockResolvedValue({
      source: 'claude', perPhaseFeedback: {}, overallFeedback: 'good', drillNames: [], progressNote: null,
    });
    const store = makeStore();

    await processEvaluateJob(store, job);

    expect(store.deleteObject).toHaveBeenCalledWith('attempt-stills', 'basketball-free-throw/clip-1/setup.jpg');
    expect(store.deleteObject).toHaveBeenCalledWith('attempt-stills', 'basketball-free-throw/clip-1/followThrough.jpg');
    // Order matters: a delete must never precede (and so never risk racing)
    // the status update that tells the app the attempt is actually done.
    const completedAt = vi.mocked(store.updateProcessingStatus).mock.invocationCallOrder[0];
    const deletedAt = vi.mocked(store.deleteObject).mock.invocationCallOrder[0];
    expect(deletedAt).toBeGreaterThan(completedAt);
  });

  // The five-hardcoded-arrays regression, pass 2: both the raw-still
  // download and the post-complete cleanup used basketball's four phase
  // names for EVERY skill, so a golf attempt downloaded four 404s and left
  // its four real stills in the bucket forever.
  it("downloads and cleans up the phases the extraction resolved, not a fixed basketball four", async () => {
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
    const deletedPaths = vi.mocked(store.deleteObject).mock.calls.map((call) => call[1]);
    expect(deletedPaths.sort()).toEqual([
      'golf-iron-swing/clip-1/address.jpg',
      'golf-iron-swing/clip-1/finish.jpg',
      'golf-iron-swing/clip-1/impact.jpg',
      'golf-iron-swing/clip-1/top.jpg',
    ]);
  });

  it('still marks the attempt complete even when deleting a still fails - cleanup is best-effort, not load-bearing', async () => {
    vi.mocked(generateFeedback).mockResolvedValue({
      source: 'claude', perPhaseFeedback: {}, overallFeedback: 'good', drillNames: [], progressNote: null,
    });
    const store = makeStore({ deleteObject: vi.fn().mockRejectedValue(new Error('storage hiccup')) });

    await processEvaluateJob(store, job);

    expect(store.updateProcessingStatus).toHaveBeenCalledWith('clip-1', 'complete');
    expect(store.updateProcessingStatus).not.toHaveBeenCalledWith('clip-1', 'error', expect.anything());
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
