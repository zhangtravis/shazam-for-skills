import { describe, it, expect, vi } from 'vitest';
import type { SupabaseStore, QueueStore } from 'supabase-client';
import { runOneEvaluateJob, EVALUATE_LEASE_SECONDS } from '../src/evaluateJob';

const job = { clipId: 'clip', extractionId: 'extraction', skill: 'basketball-free-throw' };
function fixtures(readCount = 1) {
  const store = {
    getVideoClipById: vi.fn().mockResolvedValue({ id: 'clip', skill: job.skill, role: 'attempt', user_id: 'owner' }),
    getPoseExtractionSummaryById: vi.fn().mockResolvedValue({ id: 'extraction', clip_id: 'clip' }),
    getAttemptEvaluationByExtractionId: vi.fn().mockResolvedValue({ id: 'existing' }),
    updateProcessingStatus: vi.fn().mockResolvedValue(undefined),
  };
  const queue = { read: vi.fn().mockResolvedValue({ msgId: 1, readCount, message: job }), archive: vi.fn().mockResolvedValue(undefined) };
  return { store, queue, run: () => runOneEvaluateJob(store as unknown as SupabaseStore, queue as unknown as QueueStore) };
}
describe('bounded durable worker', () => {
  it('returns empty without writes', async () => {
    const f = fixtures(); f.queue.read.mockResolvedValue(null);
    expect(await f.run()).toBe('empty'); expect(f.queue.archive).not.toHaveBeenCalled();
  });
  it('reuses an evaluation and archives only after completing status', async () => {
    const f = fixtures(); expect(await f.run()).toBe('complete');
    expect(f.queue.read).toHaveBeenCalledWith('evaluate_jobs', EVALUATE_LEASE_SECONDS);
    expect(f.store.updateProcessingStatus).toHaveBeenCalledWith('clip', 'complete');
    expect(f.queue.archive).toHaveBeenCalledWith('evaluate_jobs', 1);
  });
  it('retains transient failures for redelivery', async () => {
    const f = fixtures(); f.store.getVideoClipById.mockRejectedValue(new Error('network unavailable'));
    expect(await f.run()).toBe('retry'); expect(f.queue.archive).not.toHaveBeenCalled();
  });
  it('records terminal failure on the third delivery before archive', async () => {
    const f = fixtures(3); f.store.getAttemptEvaluationByExtractionId.mockResolvedValue(null); f.store.getVideoClipById.mockRejectedValue(new Error('network unavailable'));
    expect(await f.run()).toBe('failed');
    expect(f.store.updateProcessingStatus).toHaveBeenCalledWith('clip', 'error', { message: 'network unavailable', readCount: 3 });
    expect(f.queue.archive).toHaveBeenCalled();
  });
  it('does not archive when failure persistence fails', async () => {
    const f = fixtures(3); f.store.getAttemptEvaluationByExtractionId.mockResolvedValue(null); f.store.getVideoClipById.mockRejectedValue(new Error('network unavailable'));
    f.store.updateProcessingStatus.mockRejectedValue(new Error('database unavailable'));
    await expect(f.run()).rejects.toThrow('database unavailable'); expect(f.queue.archive).not.toHaveBeenCalled();
  });
  it('rejects extraction linkage before reading evaluation', async () => {
    const f = fixtures(); f.store.getAttemptEvaluationByExtractionId.mockResolvedValue(null); f.store.getPoseExtractionSummaryById.mockResolvedValue({ id: 'extraction', clip_id: 'another' });
    expect(await f.run()).toBe('failed'); expect(f.store.getAttemptEvaluationByExtractionId).toHaveBeenCalledWith('extraction');
  });
});

 describe('delivery reconciliation', () => {
  it('preserves completed status when the final acknowledgment fails', async () => {
    const f = fixtures(3); f.queue.archive.mockRejectedValue(new Error('archive offline'));
    await expect(f.run()).rejects.toThrow('archive offline');
    expect(f.store.updateProcessingStatus).toHaveBeenCalledExactlyOnceWith('clip', 'complete');
  });
  it('reconciles completed work even after the retry budget', async () => {
    const f = fixtures(4); expect(await f.run()).toBe('complete');
    expect(f.store.updateProcessingStatus).toHaveBeenCalledExactlyOnceWith('clip', 'complete');
  });
  it('archives malformed messages without mutating an arbitrary attempt', async () => {
    const f = fixtures(); f.queue.read.mockResolvedValue({ msgId: 1, readCount: 1, message: null } as any);
    expect(await f.run()).toBe('failed');
    expect(f.store.updateProcessingStatus).not.toHaveBeenCalled();
    expect(f.queue.archive).toHaveBeenCalled();
  });
});
