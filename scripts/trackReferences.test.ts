import { stillSeekMs } from 'pipeline';
import { describe, it, expect, vi } from 'vitest';
import fixture from '../pipeline/test/fixtures/tracks-contract-v1.json';
import { main, trackReferences, TRACKING_TIMEOUT_MS } from './trackReferences';

vi.mock('pipeline', async (original) => ({ ...await original<object>(), analyzeReferenceClip: vi.fn(() => ({
  fps: 30, canonicalYawDegrees: 0, side: 'right', phases: { contact: 2 }, metrics: {},
})) }));
const skill = { id: 'tennis-forehand', tracking: { objects: [] }, laterality: {} } as any;
function setup() {
  const store = {
    getVideoClips: vi.fn(async () => [{ id: 'clip', storage_path: 'video', label: 'reference' }]),
    getLatestPoseExtractionsForSkill: vi.fn(async () => [{ clip_id: 'clip', key_frames: { contact: 1 } }]),
    createSignedUrl: vi.fn(async () => 'video-url'), createSignedUploadUrl: vi.fn(async () => 'upload-url'),
    downloadTracks: vi.fn(async () => fixture), deleteObject: vi.fn(async () => {}),
    uploadObject: vi.fn(async () => {}), createPoseExtraction: vi.fn(async () => ({})),
  };
  const tracker = { submit: vi.fn(async (_request: any) => {}) };
  const dependencies = { store, tracker, runId: 'unique', now: () => 0, sleep: async () => {} } as any;
  return { store, tracker, dependencies };
}
describe('trackReferences', () => {
  it('dry run writes no rows or permanent tracks and reports phase moves', async () => {
    const { store, tracker, dependencies } = setup();
    const result = await trackReferences(skill, false, dependencies);
    expect(result[0].phaseChanges).toEqual(['contact 1->2']);
    expect(store.createPoseExtraction).not.toHaveBeenCalled();
    expect(store.uploadObject).not.toHaveBeenCalled();
    expect(tracker.submit.mock.calls[0][0]).toMatchObject({ callbackUrl: null });
    expect(store.deleteObject).toHaveBeenCalledWith('tracks', 'tennis-forehand/reference-runs/unique/clip.scratch.tracks.json.gz');
  });
  it('apply writes one gpu_server row per clip using versioned tracks', async () => {
    const { store, dependencies } = setup();
    await trackReferences(skill, true, dependencies);
    expect(store.createPoseExtraction).toHaveBeenCalledWith(expect.objectContaining({ extractionSource: 'gpu_server', tracksPath: 'tennis-forehand/reference-runs/unique/clip.tracks.json.gz', trackerVersion: fixture.trackerVersion, phaseSeekMs: { contact: stillSeekMs(fixture.body as any, 2) } }));
    expect(store.uploadObject).toHaveBeenCalledTimes(1);
  });
  it('reports failed tracking and continues to the next clip', async () => {
    const { store, tracker, dependencies } = setup();
    store.getVideoClips.mockResolvedValue([{ id: 'bad', storage_path: 'bad' }, { id: 'clip', storage_path: 'video' }] as any);
    tracker.submit.mockRejectedValueOnce(new Error('submission failed'));
    const results = await trackReferences(skill, true, dependencies);
    expect(results[0].error).toContain('submission failed');
    expect(results[1].error).toBeUndefined();
    expect(store.createPoseExtraction).toHaveBeenCalledTimes(1);
    expect(store.deleteObject).toHaveBeenCalledTimes(2);
  });
  it('times out in fifteen minutes with a deterministic clock', async () => {
    const { store, dependencies } = setup();
    store.downloadTracks.mockRejectedValue(new Error('Object not found'));
    let now = 0;
    dependencies.now = () => now;
    dependencies.sleep = async (ms: number) => { now += ms; };
    const results = await trackReferences(skill, false, dependencies);
    expect(now).toBe(TRACKING_TIMEOUT_MS);
    expect(results[0].error).toContain('timed out');
    expect(store.deleteObject).toHaveBeenCalledTimes(1);
  });
  it('rejects malformed tracks without persisting and cleans scratch', async () => {
    const { store, dependencies } = setup();
    store.downloadTracks.mockResolvedValue({ invalid: true } as any);
    expect((await trackReferences(skill, true, dependencies))[0].error).toBeTruthy();
    expect(store.createPoseExtraction).not.toHaveBeenCalled();
    expect(store.uploadObject).not.toHaveBeenCalled();
    expect(store.deleteObject).toHaveBeenCalledTimes(1);
  });
});

it('fails loudly when required CLI configuration is absent', async () => {
  await expect(main(['tennis-forehand'], {})).rejects.toThrow('SUPABASE_SECRET_KEY');
});
it('cleans durable output if the row insert fails', async () => {
  const { store, dependencies } = setup();
  store.createPoseExtraction.mockRejectedValueOnce(new Error('insert failed'));
  const results = await trackReferences(skill, true, dependencies);
  expect(results[0].error).toContain('insert failed');
  expect(store.deleteObject).toHaveBeenCalledWith('tracks', 'tennis-forehand/reference-runs/unique/clip.tracks.json.gz');
});
it('reports original failure together with cleanup failure', async () => {
  const { store, tracker, dependencies } = setup();
  tracker.submit.mockRejectedValueOnce(new Error('submit failed'));
  store.deleteObject.mockRejectedValueOnce(new Error('cleanup failed'));
  const results = await trackReferences(skill, false, dependencies);
  expect(results[0].error).toContain('submit failed');
  expect(results[0].error).toContain('cleanup failed');
});
it('does not retry permission failures as pending jobs', async () => {
  const { store, dependencies } = setup();
  store.downloadTracks.mockRejectedValue(new Error('permission denied'));
  expect((await trackReferences(skill, false, dependencies))[0].error).toContain('permission denied');
  expect(store.downloadTracks).toHaveBeenCalledTimes(1);
});

it('rejects path traversal in version identifiers', async () => {
  const { referenceTracksPath } = await import('supabase-client');
  expect(referenceTracksPath('tennis-forehand', 'clip', 'run')).toBe('tennis-forehand/reference-runs/run/clip.tracks.json.gz');
  for (const segment of ['../clip', '', 'clip/name', '.']) {
    expect(() => referenceTracksPath('tennis-forehand', segment, 'run')).toThrow('invalid path segment');
    expect(() => referenceTracksPath('tennis-forehand', 'clip', segment)).toThrow('invalid path segment');
  }
});
it('handles a skill with no reference clips without submitting jobs', async () => {
  const { store, tracker, dependencies } = setup();
  store.getVideoClips.mockResolvedValue([]);
  expect(await trackReferences(skill, false, dependencies)).toEqual([]);
  expect(tracker.submit).not.toHaveBeenCalled();
});
it('reports all phases when a clip has no previous extraction', async () => {
  const { store, dependencies } = setup();
  store.getLatestPoseExtractionsForSkill.mockResolvedValue([]);
  expect((await trackReferences(skill, false, dependencies))[0].phaseChanges).toEqual(['contact']);
});
