import { describe, expect, it, vi } from 'vitest';
import fixture from '../../pipeline/test/fixtures/tracks-contract-v1.json';
import { analyzeReferenceClip } from 'pipeline';
import { allowedDriftSkills, recomputeReference } from '../verifyReferencePhases';

// Body-only analysis puts tennis contact at frame 5; the ball and racket move
// it to frame 2. A gate that drops the object tracks reports every
// ball-measured contact as drift.
vi.mock('pipeline', async (original) => ({
  ...await original<object>(),
  analyzeReferenceClip: vi.fn((_frames: unknown, _laterality: unknown, _skill: unknown, options?: { objects?: unknown }) => ({
    phases: { contact: options?.objects ? 2 : 5 }, metrics: {},
  })),
}));

const SKILLS = ['basketball-free-throw', 'golf-iron-swing', 'tennis-forehand'];
const skill = { id: 'tennis-forehand', laterality: {} } as any;

describe('allowedDriftSkills', () => {
  it('is empty without the flag, so every skill gates', () => {
    expect(allowedDriftSkills(['--fail-on-drift'], SKILLS)).toEqual(new Set());
  });

  it('exempts exactly the named skills', () => {
    expect(allowedDriftSkills(['--fail-on-drift', '--allow-drift', 'tennis-forehand'], SKILLS)).toEqual(new Set(['tennis-forehand']));
  });

  it('rejects a typo rather than exempting nothing', () => {
    expect(() => allowedDriftSkills(['--allow-drift', 'tennis-forhand'], SKILLS)).toThrow(/unknown: tennis-forhand/);
    expect(() => allowedDriftSkills(['--allow-drift'], SKILLS)).toThrow(/needs known skill ids/);
  });
});

describe('recomputeReference', () => {
  const tracked = { landmarks: fixture.body as any, tracks_path: 'tennis-forehand/reference-runs/r/c.tracks.json.gz', key_frames: { contact: 2 } as any, features: {} };

  it('re-analyses a server-tracked row with its object tracks, so a ball-measured contact is not drift', async () => {
    const store = { downloadTracks: vi.fn(async () => fixture) };
    const result = await recomputeReference(tracked, skill, store);
    expect(store.downloadTracks).toHaveBeenCalledWith(tracked.tracks_path);
    expect(analyzeReferenceClip).toHaveBeenLastCalledWith(fixture.body, {}, skill, { objects: fixture.objects });
    expect(result).toMatchObject({ phases: { contact: 2 }, moved: [] });
  });

  it('still reports real drift on a tracked row', async () => {
    const result = await recomputeReference({ ...tracked, key_frames: { contact: 7 } as any }, skill, { downloadTracks: vi.fn(async () => fixture) });
    expect(result).toMatchObject({ moved: ['contact 7->2'] });
  });

  it('fails a tracked row whose tracks cannot be read, rather than falling back to body-only landmarks', async () => {
    const result = await recomputeReference(tracked, skill, { downloadTracks: vi.fn().mockRejectedValue(new Error('Object not found')) });
    expect(result).toEqual({ error: expect.stringContaining('Object not found') });
  });

  it('re-analyses a legacy row from its landmarks without touching Storage', async () => {
    const store = { downloadTracks: vi.fn() };
    const result = await recomputeReference({ landmarks: fixture.body as any, key_frames: { contact: 5 } as any, features: {} }, skill, store);
    expect(store.downloadTracks).not.toHaveBeenCalled();
    expect(result).toMatchObject({ moved: [] });
  });

  it('reports a legacy row with no landmarks instead of skipping it', async () => {
    expect(await recomputeReference({ landmarks: [], key_frames: null, features: {} }, skill, { downloadTracks: vi.fn() }))
      .toEqual({ error: 'NO LANDMARKS - cannot recompute' });
  });
});
