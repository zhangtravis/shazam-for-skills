import { expect, it, vi } from 'vitest';
import fixture from '../pipeline/test/fixtures/tracks-contract-v1.json';
import { analyzeReferenceClip } from 'pipeline';
import { analyzeStoredReference } from './referenceTracksAnalysis';
vi.mock('pipeline', async (original) => ({ ...await original<object>(), analyzeReferenceClip: vi.fn(() => ({ phases: {} })) }));
it('retains tracked objects and paired body while reanalyzing a server row', async () => {
  const store = { downloadTracks: vi.fn(async () => fixture) };
  await analyzeStoredReference({ landmarks: [], tracks_path: 'versioned' }, { laterality: {} } as any, store);
  expect(store.downloadTracks).toHaveBeenCalledWith('versioned');
  expect(analyzeReferenceClip).toHaveBeenLastCalledWith(fixture.body, {}, expect.anything(), { objects: fixture.objects });
});
it('preserves legacy landmark analysis without fetching tracks', async () => {
  const store = { downloadTracks: vi.fn() };
  await analyzeStoredReference({ landmarks: [] }, { laterality: {} } as any, store);
  expect(store.downloadTracks).not.toHaveBeenCalled();
  expect(analyzeReferenceClip).toHaveBeenLastCalledWith([], {}, expect.anything());
});
it('surfaces missing or malformed server tracks instead of losing object signals', async () => {
  await expect(analyzeStoredReference({ landmarks: [], tracks_path: 'missing' }, {} as any, { downloadTracks: vi.fn().mockRejectedValue(new Error('missing')) })).rejects.toThrow('missing');
  await expect(analyzeStoredReference({ landmarks: [], tracks_path: 'invalid' }, {} as any, { downloadTracks: vi.fn().mockResolvedValue({}) })).rejects.toThrow();
});
it('recomputes seek times from paired tracks when a phase moves', async () => {
  vi.mocked(analyzeReferenceClip).mockReturnValueOnce({ phases: { contact: 2 } } as any);
  const analysis = await analyzeStoredReference({ landmarks: [], tracks_path: 'versioned' }, { laterality: {} } as any,
    { downloadTracks: vi.fn(async () => fixture) });
  expect((analysis as any).phaseSeekMs).toEqual({ contact: 84 });
});
it('repairs stale seek maps even when phase indices stay unchanged', async () => {
  const { changedSeekTimes } = await import('./referenceTracksAnalysis');
  expect(changedSeekTimes({ contact: 84 }, { contact: 49.5 })).toEqual(['contact']);
  expect(changedSeekTimes({ contact: 84 }, null)).toEqual(['contact']);
  expect(changedSeekTimes({ contact: 84 }, { contact: 84 })).toEqual([]);
  expect(changedSeekTimes({ contact: 84 }, { contact: 84, ready: 1 })).toEqual(['ready']);
});
