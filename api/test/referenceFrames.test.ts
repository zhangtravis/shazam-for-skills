import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseStore, QueueStore, VideoClipRow, PoseExtractionRow, PoseExtractionSummary } from 'supabase-client';
import { buildServer } from '../src/server';
import { clearReferenceFrameMemo } from '../src/routes/referenceFrames';

function makeReferenceClip(skill: string): VideoClipRow {
  return {
    id: 'ref-clip-1',
    skill,
    role: 'reference',
    label: 'down-the-line',
    storage_path: `${skill}/reference/ref-clip-1.mp4`,
    user_id: null,
    session_id: null,
    processing_status: 'complete',
    processing_error: null,
    tracking_started_at: null,
    tracking_progress: null,
    source: 'real',
    generation: null,
    created_at: '2026-08-02T00:00:00Z',
  };
}

/** One [x, y, z, visibility] landmark tuple per pipeline/src/types.ts -
 * only x/y matter to this route, z/visibility are filler. */
function landmark(x: number, y: number): [number, number, number, number] {
  return [x, y, 0, 1];
}

/** A full pose_extractions row. `landmarks` is indexed by frame index
 * (see scripts/renderKeyFrameStills.ts's identical `landmarks[frameIdx]`),
 * matching `key_frames`' phase -> frameIndex map below. */
function makeExtraction(): PoseExtractionRow {
  return {
    id: 'extraction-1',
    clip_id: 'ref-clip-1',
    fps: 30,
    canonical_yaw_degrees: 0,
    shooting_side: 'right',
    side_corrected: false,
    key_frames: { address: 0, top: 1, impact: 2 },
    features: {} as PoseExtractionRow['features'],
    landmarks: [
      { frameIdx: 0, timestampMs: 0, detected: true, image: [landmark(0.1, 0.2), landmark(0.3, 0.4)] },
      { frameIdx: 1, timestampMs: 33, detected: true, image: [landmark(0.5, 0.6), landmark(0.7, 0.8)] },
      { frameIdx: 2, timestampMs: 66, detected: true, image: [landmark(0.9, 0.1), landmark(0.2, 0.3)] },
    ],
    dtw_confidence: null,
    extraction_source: 'ios_ondevice',
    tracks_path: null,
    phase_seek_ms: null,
    tracker_version: null,
    gpu_seconds: null,
    created_at: '2026-08-02T00:00:00Z',
  };
}

/** The cheap projection of `makeExtraction()` - what the route now reads
 * first to decide the memo key. Strips `landmarks` the same way
 * `POSE_EXTRACTION_SUMMARY_COLUMNS` does on the real table. */
function makeExtractionSummary(overrides: Partial<PoseExtractionSummary> = {}): PoseExtractionSummary {
  const { landmarks: _landmarks, ...summary } = makeExtraction();
  return { ...summary, ...overrides };
}

/** Mimics the PostgREST JSON-path slice (`phase:landmarks->N->image`) the
 * real store issues: one entry per requested frame, null where there is none. */
function imageLandmarksFrom(extraction: PoseExtractionRow) {
  return vi.fn(async (_extractionId: string, frames: Record<string, number>) =>
    Object.fromEntries(Object.entries(frames).map(([phase, index]) => [phase, extraction.landmarks[index]?.image ?? null])));
}

function makeStore(overrides: Partial<Record<keyof SupabaseStore, unknown>> = {}): SupabaseStore {
  return {
    getPrimaryReferenceClip: vi.fn(async (skill: string) => (skill === 'golf-iron-swing' ? makeReferenceClip(skill) : null)),
    getLatestPoseExtractionSummary: vi.fn(async () => makeExtractionSummary()),
    getImageLandmarksAtFrames: imageLandmarksFrom(makeExtraction()),
    ...overrides,
  } as unknown as SupabaseStore;
}

const queue = {} as QueueStore;

describe('GET /v1/skills/:id/reference-frames', () => {
  let store: SupabaseStore;

  beforeEach(() => {
    // The memo is module-level state that otherwise leaks between tests -
    // without this, the "reads once" assertion below would pass for the
    // wrong reason (a prior test's warm cache, not this test's own memo hit).
    clearReferenceFrameMemo();
    store = makeStore();
  });

  it('serves one [x, y] pair per landmark for each key frame', async () => {
    const app = buildServer(store, queue);
    const res = await app.inject({ method: 'GET', url: '/v1/skills/golf-iron-swing/reference-frames' });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.side).toBe('right');
    expect(Object.keys(body.frames).sort()).toEqual(['address', 'impact', 'top']);
    expect(body.frames.impact[0]).toHaveLength(2);
  });

  it('does not convert coordinates, which are already normalized', async () => {
    const app = buildServer(store, queue);
    const res = await app.inject({ method: 'GET', url: '/v1/skills/golf-iron-swing/reference-frames' });
    for (const frame of Object.values(res.json().frames) as Array<Array<[number, number]>>) {
      for (const [x, y] of frame) {
        expect(x).toBeGreaterThanOrEqual(0);
        expect(x).toBeLessThanOrEqual(1);
        expect(y).toBeGreaterThanOrEqual(0);
        expect(y).toBeLessThanOrEqual(1);
      }
    }
  });

  it('404s for an unknown skill', async () => {
    const app = buildServer(store, queue);
    const res = await app.inject({ method: 'GET', url: '/v1/skills/not-a-skill/reference-frames' });
    expect(res.statusCode).toBe(404);
  });

  it('404s for a skill with no primary reference clip', async () => {
    // basketball-free-throw, not tennis-groundstroke: tennis has no skill
    // file on this branch (content/skills/ only has basketball-free-throw
    // and golf-iron-swing), so it 404s at the earlier listSkillIds() guard
    // and never reaches getPrimaryReferenceClip - the guard this case
    // claims to cover. basketball-free-throw is a real skill id, so the
    // fake store's null-for-anything-but-golf getPrimaryReferenceClip is
    // what produces this 404 instead.
    const app = buildServer(store, queue);
    const res = await app.inject({ method: 'GET', url: '/v1/skills/basketball-free-throw/reference-frames' });
    expect(res.statusCode).toBe(404);
  });

  it("404s when the reference extraction has no shooting_side recorded", async () => {
    // Forced by tsc's strict mode (shooting_side: Side | null on the row),
    // not chosen defensively - see referenceFrames.ts's guard comment. Pins
    // it as real, load-bearing behaviour rather than an unexercised branch.
    const noSideStore = makeStore({
      getLatestPoseExtractionSummary: vi.fn(async () => makeExtractionSummary({ shooting_side: null })),
    });
    const app = buildServer(noSideStore, queue);
    const res = await app.inject({ method: 'GET', url: '/v1/skills/golf-iron-swing/reference-frames' });
    expect(res.statusCode).toBe(404);
  });

  it('reads the key-frame landmarks once and serves later requests from the memo', async () => {
    const app = buildServer(store, queue);
    await app.inject({ method: 'GET', url: '/v1/skills/golf-iron-swing/reference-frames' });
    await app.inject({ method: 'GET', url: '/v1/skills/golf-iron-swing/reference-frames' });
    expect(store.getImageLandmarksAtFrames).toHaveBeenCalledTimes(1);
  });

  // The full landmarks array is 0.7-3 MB per reference clip and this route
  // runs on the results card; asking for exactly the key frames is the fix.
  it('asks only for the key frames it serves, never the whole landmarks array', async () => {
    const app = buildServer(store, queue);
    await app.inject({ method: 'GET', url: '/v1/skills/golf-iron-swing/reference-frames' });
    expect(store.getImageLandmarksAtFrames).toHaveBeenCalledWith('extraction-1', { address: 0, top: 1, impact: 2 });
  });

  it('serves the newest extraction\'s landmarks after a re-extract, not the memoised old ones', async () => {
    // Pins the I1 regression: `scripts/ingestReferencesIOS.ts --reextract`
    // reuses the existing clip row but writes a NEW pose_extractions row, so
    // clip id stays put while extraction id moves. Keying the memo on clip
    // id (the bug) served this second request the first extraction's stale
    // landmarks; keying on extraction id (the fix) must not. Run against the
    // pre-fix code (memo keyed by clip.id) and this test fails - the second
    // assertion sees the OLD [0.1, 0.2] landmark instead of the new [0.9, 0.9].
    const oldExtraction = makeExtraction();
    const newExtraction: PoseExtractionRow = {
      ...makeExtraction(),
      id: 'extraction-2',
      landmarks: [
        { frameIdx: 0, timestampMs: 0, detected: true, image: [landmark(0.9, 0.9), landmark(0.3, 0.4)] },
        { frameIdx: 1, timestampMs: 33, detected: true, image: [landmark(0.5, 0.6), landmark(0.7, 0.8)] },
        { frameIdx: 2, timestampMs: 66, detected: true, image: [landmark(0.9, 0.1), landmark(0.2, 0.3)] },
      ],
    };

    let latestExtraction = oldExtraction;
    const store = makeStore({
      // The route reads the cheap summary first to decide the memo key -
      // it must reflect whichever extraction is "latest" at request time,
      // exactly like the real getLatestPoseExtractionSummary would after a
      // re-extract lands a new row.
      getLatestPoseExtractionSummary: vi.fn(async () => makeExtractionSummary({ id: latestExtraction.id })),
      getImageLandmarksAtFrames: vi.fn((id: string, frames: Record<string, number>) => imageLandmarksFrom(latestExtraction)(id, frames)),
    });
    const app = buildServer(store, queue);

    const first = await app.inject({ method: 'GET', url: '/v1/skills/golf-iron-swing/reference-frames' });
    expect(first.json().frames.address[0]).toEqual([0.1, 0.2]);

    // Simulate `--reextract`: same clip, a brand-new pose_extractions row.
    latestExtraction = newExtraction;

    const second = await app.inject({ method: 'GET', url: '/v1/skills/golf-iron-swing/reference-frames' });
    expect(second.json().frames.address[0]).toEqual([0.9, 0.9]);
  });
});

it('serves reviewed forehand landmarks at the same frames as the rendered presentation', async () => {
  clearReferenceFrameMemo();
  const slice = vi.fn(async (_id, phases) => Object.fromEntries(Object.entries(phases).map(([phase, index]) => [phase, [landmark(Number(index) / 225, 0.5)]])));
  const store = makeStore({
    // tennis-forehand declares displayReferenceLabel, so the clip is resolved
    // by label rather than by "oldest row" (see displayReference.ts).
    getVideoClipByLabel: vi.fn(async () => makeReferenceClip('tennis-forehand')),
    getLatestPoseExtractionSummary: vi.fn(async () => makeExtractionSummary({
      id: '65b1c2c5-e42d-44e7-b3a0-1c310e77c809', key_frames: { ready: 8, backswingTop: 20, contact: 213, finish: 219 },
    })),
    getImageLandmarksAtFrames: slice,
  });
  const app = buildServer(store, queue);
  const response = await app.inject({ method: 'GET', url: '/v1/skills/tennis-forehand/reference-frames' });
  expect(response.statusCode).toBe(200);
  expect(slice).toHaveBeenCalledWith('65b1c2c5-e42d-44e7-b3a0-1c310e77c809', { ready: 20, backswingTop: 50, contact: 179, finish: 219 });
  expect(response.json().frames.contact[0]).toEqual([179 / 225, 0.5]);
  await app.close();
});

// Which clip the app draws as "the coach" is a content decision, not
// "whichever row is oldest". Live on 2026-09-15 the oldest tennis-forehand
// reference was `forehand-df27cf8357`, filmed from behind - a clip the
// pipeline REJECTS when a user submits one - so every forehand comparison put
// a front-view attempt beside a back-view coach.
const forehandSkill = JSON.parse(readFileSync(new URL('../../content/skills/tennis-forehand.json', import.meta.url), 'utf8')) as { displayReferenceLabel: string };

describe('the skill-declared display reference clip', () => {
  beforeEach(() => clearReferenceFrameMemo());

  it('serves the declared clip rather than the oldest reference row', async () => {
    const byLabel = vi.fn(async () => makeReferenceClip('tennis-forehand'));
    const oldest = vi.fn(async () => makeReferenceClip('tennis-forehand'));
    const store = makeStore({ getVideoClipByLabel: byLabel, getPrimaryReferenceClip: oldest });
    const app = buildServer(store, queue);

    const res = await app.inject({ method: 'GET', url: '/v1/skills/tennis-forehand/reference-frames' });

    expect(res.statusCode).toBe(200);
    // The label itself is content, and changes when a better reference clip
    // is chosen - what this pins is that the route asks for the DECLARED one.
    expect(byLabel).toHaveBeenCalledWith('tennis-forehand', forehandSkill.displayReferenceLabel);
    expect(oldest).not.toHaveBeenCalled();
    await app.close();
  });

  it('serves no reference at all when the declared clip is missing, never a different one', async () => {
    const store = makeStore({
      getVideoClipByLabel: vi.fn(async () => null),
      getPrimaryReferenceClip: vi.fn(async () => makeReferenceClip('tennis-forehand')),
    });
    const app = buildServer(store, queue);

    const res = await app.inject({ method: 'GET', url: '/v1/skills/tennis-forehand/reference-frames' });

    expect(res.statusCode).toBe(404);
    await app.close();
  });

  it('still falls back to the oldest row for a skill that declares nothing', async () => {
    const oldest = vi.fn(async (skill: string) => makeReferenceClip(skill));
    const store = makeStore({ getPrimaryReferenceClip: oldest, getVideoClipByLabel: vi.fn(async () => null) });
    const app = buildServer(store, queue);

    const res = await app.inject({ method: 'GET', url: '/v1/skills/golf-iron-swing/reference-frames' });

    expect(res.statusCode).toBe(200);
    expect(oldest).toHaveBeenCalledWith('golf-iron-swing');
    await app.close();
  });
});

it('signs fresh clean URLs on memo hits without re-reading full pose data', async () => {
 clearReferenceFrameMemo();
 const path='golf-iron-swing/extraction-1/impact.clean.jpg';
 let version='v1';
 const store=makeStore({getStorageObjectVersions:vi.fn(async()=>new Map([[path,version]])),createSignedUrls:vi.fn(async()=>new Map([[path,`signed-${version}`]]))});
 const app=buildServer(store,queue);
 const url='/v1/skills/golf-iron-swing/reference-frames?comparison=1';
 const first=(await app.inject({method:'GET',url})).json();
 expect(first.visibility.impact).toEqual([1,1]);expect(first.cleanStillUrls.impact).toBe('signed-v1#v=v1');
 version='v2';const second=(await app.inject({method:'GET',url})).json();
 expect(second.cleanStillUrls.impact).toBe('signed-v2#v=v2');expect(store.getImageLandmarksAtFrames).toHaveBeenCalledTimes(1);
 const legacy=(await app.inject({method:'GET',url:'/v1/skills/golf-iron-swing/reference-frames'})).json();expect(legacy.visibility).toBeUndefined();expect(legacy.cleanStillUrls).toBeUndefined();await app.close();
});
