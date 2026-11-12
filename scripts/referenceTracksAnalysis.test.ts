import { describe, expect, it, vi } from 'vitest';
import fixture from '../pipeline/test/fixtures/tracks-contract-v1.json';
import { analyzeReferenceClip, parseClipTracks, stillSeekMs } from 'pipeline';
import { analyzeStoredReference, analyzeTracks, changedSeekTimes, reanalysisChanges } from './referenceTracksAnalysis';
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
  expect(analysis.phaseSeekMs).toEqual({ contact: 84 });
});
it('gives a legacy on-device row no seek map: those rows never carried one', async () => {
  vi.mocked(analyzeReferenceClip).mockReturnValueOnce({ phases: { contact: 0 } } as any);
  const analysis = await analyzeStoredReference({ landmarks: [{ frameIdx: 0, timestampMs: 0, detected: false }] }, { laterality: {} } as any, { downloadTracks: vi.fn() });
  expect(analysis.phaseSeekMs).toBeUndefined();
});
it('repairs stale seek maps even when phase indices stay unchanged', () => {
  expect(changedSeekTimes({ contact: 84 }, { contact: 49.5 })).toEqual(['contact']);
  expect(changedSeekTimes({ contact: 84 }, null)).toEqual(['contact']);
  expect(changedSeekTimes({ contact: 84 }, { contact: 84 })).toEqual([]);
  expect(changedSeekTimes({ contact: 84 }, { contact: 84, ready: 1 })).toEqual(['ready']);
});

describe('analyzeTracks', () => {
  // The one analysis track-references (dry run AND apply), reanalyze-references
  // and verify-reference-phases share, so they cannot disagree about a tracks object.
  it('analyses the body with its paired object tracks and seeks from the same body timestamps', () => {
    vi.mocked(analyzeReferenceClip).mockReturnValueOnce({ phases: { contact: 2 } } as any);
    const tracks = parseClipTracks(fixture);
    const analysis = analyzeTracks(tracks, { laterality: { model: 'x' } } as any);
    expect(analyzeReferenceClip).toHaveBeenLastCalledWith(tracks.body, { model: 'x' }, expect.anything(), { objects: tracks.objects });
    expect(analysis.phaseSeekMs).toEqual({ contact: stillSeekMs(tracks.body, 2) });
  });
});

describe('reanalysisChanges', () => {
  const row = { key_frames: { contact: 2 } as any, features: { elbow: { value: 100 } }, phase_seek_ms: { contact: 84 } };
  const same = { phases: { contact: 2 } as any, metrics: { elbow: { value: 100 } }, phaseSeekMs: { contact: 84 } };

  it('is no write and no rebuild when nothing moved', () => {
    expect(reanalysisChanges(same, row)).toMatchObject({ needsWrite: false, needsBandRebuild: false });
  });

  it('writes a seek-only repair but never puts the skill on the rebuild list: seek times are attempt-only data', () => {
    const changes = reanalysisChanges(same, { ...row, phase_seek_ms: { contact: 50 } });
    expect(changes).toMatchObject({ seekTimes: ['contact'], needsWrite: true, needsBandRebuild: false });
  });

  it('rebuilds on a moved phase or a changed metric', () => {
    expect(reanalysisChanges({ ...same, phases: { contact: 3 } as any }, row)).toMatchObject({ phases: ['contact 2->3'], needsBandRebuild: true });
    expect(reanalysisChanges({ ...same, metrics: { elbow: { value: 101 } } }, row)).toMatchObject({ metrics: ['elbow 100.00->101.00'], needsBandRebuild: true });
  });

  it('never compares seek times for a legacy row, so it is not rewritten just to add a seek map', () => {
    const legacy = reanalysisChanges({ ...same, phaseSeekMs: undefined }, { ...row, phase_seek_ms: null });
    expect(legacy).toMatchObject({ seekTimes: [], needsWrite: false, needsBandRebuild: false });
  });
});
