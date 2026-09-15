import { describe, expect, it, vi } from 'vitest';
import type { SupabaseStore } from 'supabase-client';
import { generateFeedback } from 'coach';
import { processEvaluateJob, derivePriorFlaws } from '../src/coachWorker';

// Mocked so tests never make a real Claude call - this test is about the
// CONTROL FLOW (does a failure anywhere get recorded as
// processing_status='error'), not the coaching logic itself, which already
// has its own test suite.
vi.mock('coach', () => ({ generateFeedback: vi.fn() }));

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
    getAttemptEvaluationByExtractionId: vi.fn().mockResolvedValue(null),
    getPoseExtractionSummaryById: vi.fn().mockResolvedValue(makeExtraction()),
    getReferenceBand: vi.fn().mockResolvedValue({ id: 'band-1', skill: 'basketball-free-throw', metrics: {}, source_extraction_ids: [], updated_at: '' }),
    getLatestAttemptEvaluationForSkill: vi.fn().mockResolvedValue(null),
    createAttemptEvaluation: vi.fn().mockResolvedValue({ id: 'eval-1' }),
    getVideoClipById: vi.fn().mockResolvedValue({
      id: 'clip-1', skill: 'basketball-free-throw', role: 'attempt', label: null,
      storage_path: 'basketball-free-throw/attempt/1.mov', user_id: null, session_id: null,
      processing_status: 'analyzing', processing_error: null, created_at: '',
    }),
    downloadObject: vi.fn().mockResolvedValue(new ArrayBuffer(0)),
    uploadObject: vi.fn().mockResolvedValue(undefined),
    deleteObject: vi.fn().mockResolvedValue(undefined),
    updateProcessingStatus: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  } as unknown as SupabaseStore;
}

const job = { extractionId: 'extraction-1', clipId: 'clip-1', skill: 'basketball-free-throw' };

describe('processEvaluateJob', () => {
  it('marks the attempt complete on success', async () => {
    vi.mocked(generateFeedback).mockResolvedValue({
      source: 'claude', perPhaseFeedback: {}, overallFeedback: 'good', drillNames: [], drillRationale: null, progressNote: null,
    });
    const store = makeStore();

    await processEvaluateJob(store, job);

    expect(store.createAttemptEvaluation).toHaveBeenCalled();
    expect(store.updateProcessingStatus).toHaveBeenCalledWith('clip-1', 'complete');
  });

  // As of issue #44 the phone renders both passes itself and uploads
  // finished JPEGs straight to `rendered-frames` - this worker never reads or
  // writes Storage at all any more.
  it('never touches Storage - the phone owns rendering now', async () => {
    vi.mocked(generateFeedback).mockResolvedValue({
      source: 'claude', perPhaseFeedback: {}, overallFeedback: 'good', drillNames: [], drillRationale: null, progressNote: null,
    });
    const store = makeStore();

    await processEvaluateJob(store, job);

    expect(store.downloadObject).not.toHaveBeenCalled();
    expect(store.uploadObject).not.toHaveBeenCalled();
    expect(store.deleteObject).not.toHaveBeenCalled();
  });

  it('still marks the attempt complete', async () => {
    vi.mocked(generateFeedback).mockResolvedValue({
      source: 'claude', perPhaseFeedback: {}, overallFeedback: 'good', drillNames: [], drillRationale: null, progressNote: null,
    });
    const store = makeStore();

    await processEvaluateJob(store, job);

    expect(store.updateProcessingStatus).toHaveBeenCalledWith('clip-1', 'complete');
  });

  // The actual regression: a failure anywhere in the handler (here: the
  // Claude call) must be caught by processEvaluateJob's own try/catch and
  // turned into an 'error' status. If it instead propagated out to
  // runQueueLoop's generic catch, which only logs, video_clips.processing_status
  // would stay stuck on 'analyzing' forever, and the app's poller would spin
  // indefinitely with no error ever surfaced.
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

  it('records a terminal error when the extraction is missing', async () => {
    const store = makeStore({ getPoseExtractionSummaryById: vi.fn().mockResolvedValue(null) });

    await processEvaluateJob(store, job);

    expect(store.updateProcessingStatus).toHaveBeenCalledWith('clip-1', 'error', 'Job extraction/clip mismatch');
  });
});

describe('derivePriorFlaws', () => {
  it('derives prior flaws from headline, falling back to a legacy feedback string', () => {
    const modern = { release: { headline: 'Elbow flares', priorityJoint: 'elbow', feedback: undefined } };
    const legacy = { release: { feedback: 'elbow flares out', priorityJoint: 'elbow' } };
    expect(derivePriorFlaws({ coach_output: { perPhaseFeedback: modern } } as any)).toEqual(['Elbow flares']);
    expect(derivePriorFlaws({ coach_output: { perPhaseFeedback: legacy } } as any)).toEqual(['elbow flares out']);
  });
});
