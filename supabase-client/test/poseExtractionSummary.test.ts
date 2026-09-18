/**
 * `pose_extractions.landmarks` is every frame's raw image+world coordinates -
 * measured at 2.73 MB for a 600-frame clip. Any read path that does not draw
 * a skeleton must not pull it: `GET /v1/attempts?skill=...` used to fetch it
 * TWICE per attempt, used it zero times, and died with
 * "canceling statement due to statement timeout".
 *
 * These tests pin the projection itself, since that is the whole fix - the
 * query shape is invisible in an integration test that only checks the JSON
 * that comes back.
 */
import { describe, expect, it, vi } from 'vitest';
import { POSE_EXTRACTION_SUMMARY_COLUMNS, SupabaseStore } from '../src/SupabaseStore';

/** Minimal PostgREST builder double: records the `select` it was handed and
 * resolves like a real one at the end of the chain. */
function fakeClient(row: unknown = null, listRows: unknown[] = []) {
  const calls: string[] = [];
  const builder: Record<string, unknown> = {
    in: vi.fn(() => builder),
    then: (resolve: (value: unknown) => void) => resolve({ data: listRows, error: null }),
    select: vi.fn((columns: string) => {
      calls.push(columns);
      return builder;
    }),
    eq: vi.fn(() => builder),
    order: vi.fn(() => builder),
    limit: vi.fn(() => builder),
    maybeSingle: vi.fn(async () => ({ data: row, error: null })),
  };
  return { calls, client: { from: vi.fn(() => builder) } };
}

function storeWith(client: unknown, landmarksCache?: ReturnType<typeof memoryCache>, userId?: string): SupabaseStore {
  process.env.SUPABASE_URL ??= 'https://example.supabase.co';
  process.env.SUPABASE_SECRET_KEY ??= 'sb_secret_example';
  const store = new SupabaseStore('service', { landmarksCache, userId });
  (store as unknown as { client: unknown }).client = client;
  return store;
}

describe('POSE_EXTRACTION_SUMMARY_COLUMNS', () => {
  it('does not include landmarks - that is the entire point', () => {
    expect(POSE_EXTRACTION_SUMMARY_COLUMNS).not.toContain('landmarks');
  });

  // Every field api/'s AttemptView and reference-clip views actually read.
  // If a view starts reading a new column, this list is what has to grow -
  // and a missing column reads as `undefined`, not as an error.
  it('includes every column the API read paths use', () => {
    for (const column of ['id', 'clip_id', 'fps', 'shooting_side', 'key_frames', 'features', 'canonical_yaw_degrees', 'created_at']) {
      expect(POSE_EXTRACTION_SUMMARY_COLUMNS).toContain(column);
    }
  });
});

describe('summary reads', () => {
  it('getLatestPoseExtractionSummary selects the summary columns, never *', async () => {
    const { calls, client } = fakeClient({ id: 'extraction-1' });

    await storeWith(client).getLatestPoseExtractionSummary('clip-1');

    expect(calls).toEqual([POSE_EXTRACTION_SUMMARY_COLUMNS]);
    expect(calls[0]).not.toBe('*');
  });

  it('getPoseExtractionSummaryById selects the summary columns, never *', async () => {
    const { calls, client } = fakeClient({ id: 'extraction-1' });

    await storeWith(client).getPoseExtractionSummaryById('extraction-1');

    expect(calls).toEqual([POSE_EXTRACTION_SUMMARY_COLUMNS]);
  });

  // Reads that genuinely need every frame (reanalysis, band rebuilds,
  // devtools) still get landmarks - but as a second, cacheable query, since
  // landmarks never change once written.
  it('a full read fetches the summary, then only the landmarks, and fills the cache', async () => {
    const { calls, client } = fakeClient({ id: 'extraction-1', clip_id: 'clip-1' }, [{ id: 'extraction-1', landmarks: [{ frameIdx: 0 }] }]);
    const cache = memoryCache();

    const row = await storeWith(client, cache).getLatestPoseExtraction('clip-1');

    expect(calls).toEqual([POSE_EXTRACTION_SUMMARY_COLUMNS, 'id, landmarks']);
    expect(row?.landmarks).toEqual([{ frameIdx: 0 }]);
    expect(cache.get('extraction-1')).toEqual([{ frameIdx: 0 }]);
  });

  // One query for every row hit a statement timeout on 14 tennis references
  // with a cold cache: Postgres detoasts and serializes all of them first.
  it('fetches landmarks in bounded chunks, not one query for everything', async () => {
    const ids = Array.from({ length: 7 }, (_, i) => `extraction-${i}`);
    const requested: string[][] = [];
    const builder: Record<string, unknown> = {
      select: vi.fn(() => builder),
      eq: vi.fn(() => builder),
      order: vi.fn(() => builder),
      in: vi.fn((_column: string, values: string[]) => { requested.push(values); return builder; }),
      then: (resolve: (value: unknown) => void) =>
        resolve({ data: requested.at(-1)!.map((id) => ({ id, landmarks: [{ frameIdx: 0 }] })), error: null }),
    };
    const client = { from: vi.fn(() => builder) };
    const store = storeWith(client);

    const rows = await (store as unknown as { withLandmarks(s: unknown[]): Promise<unknown[]> })
      .withLandmarks(ids.map((id) => ({ id, clip_id: 'clip-1' })));

    expect(requested.map((chunk) => chunk.length)).toEqual([3, 3, 1]);
    expect(requested.flat()).toEqual(ids);
    expect(rows).toHaveLength(7);
  });

  it('a full read downloads no landmarks when the cache already has them', async () => {
    const { calls, client } = fakeClient({ id: 'extraction-1', clip_id: 'clip-1' });
    const cache = memoryCache();
    cache.set('extraction-1', [{ frameIdx: 7 }] as never);

    const row = await storeWith(client, cache).getPoseExtractionById('extraction-1');

    expect(calls).toEqual([POSE_EXTRACTION_SUMMARY_COLUMNS]);
    expect(row?.landmarks).toEqual([{ frameIdx: 7 }]);
  });

  it('getImageLandmarksAtFrames slices key frames server-side instead of reading the array', async () => {
    const { calls, client } = fakeClient({ setup: [[0.1, 0.2, 0, 1]], release: null });

    const frames = await storeWith(client).getImageLandmarksAtFrames('extraction-1', { setup: 3, release: 40 });

    expect(calls).toEqual(['setup:landmarks->3->image,release:landmarks->40->image']);
    expect(frames).toEqual({ setup: [[0.1, 0.2, 0, 1]], release: null });
  });

  it('getImageLandmarksAtFrames refuses a label or index it would splice into the query', async () => {
    const { client } = fakeClient({});
    await expect(storeWith(client).getImageLandmarksAtFrames('e', { 'a,landmarks': 1 })).rejects.toThrow(/invalid frame/);
    await expect(storeWith(client).getImageLandmarksAtFrames('e', { setup: -1 })).rejects.toThrow(/invalid frame/);
  });

  it('submitExtractionAndEnqueue projects the RPC result, so the upload is not echoed back', async () => {
    const selects: string[] = [];
    const client = { rpc: vi.fn((_name: string, _args: unknown) => ({ select: vi.fn(async (columns: string) => { selects.push(columns); return { data: { id: 'extraction-1' }, error: null }; }) })) };
    const store = storeWith(client, undefined, '00000000-0000-0000-0000-000000000001');

    await store.submitExtractionAndEnqueue({ clipId: 'c', fps: 30, canonicalYawDegrees: 0, shootingSide: 'right', keyFrames: {}, features: {} as never, landmarks: [NOISY_FRAME] });

    expect(selects).toEqual([POSE_EXTRACTION_SUMMARY_COLUMNS]);
    expect((client.rpc.mock.calls[0]![1] as { payload: { landmarks: unknown } }).payload.landmarks).toEqual([QUANTIZED_FRAME]);
  });

  // The store is the last line: no caller can put float noise into a row.
  it('createPoseExtraction stores quantized landmarks and caches the same', async () => {
    const inserted: Array<{ landmarks: unknown }> = [];
    const builder = {
      insert: vi.fn((row: { landmarks: unknown }) => { inserted.push(row); return builder; }),
      select: vi.fn(() => builder),
      single: vi.fn(async () => ({ data: { id: 'extraction-1' }, error: null })),
    };
    const cache = memoryCache();

    await storeWith({ from: vi.fn(() => builder) }, cache).createPoseExtraction({
      clipId: 'c', fps: 30, canonicalYawDegrees: 0, shootingSide: 'right', keyFrames: {}, features: {} as never, landmarks: [NOISY_FRAME],
    });

    expect(inserted[0]!.landmarks).toEqual([QUANTIZED_FRAME]);
    expect(cache.get('extraction-1')).toEqual([QUANTIZED_FRAME]);
  });
});

const NOISY_FRAME = { frameIdx: 0, timestampMs: 0, detected: true, image: [[0.4761158525943756, 0.31249, 0, 1]], world: [[0.123456789, 0, 0]] } as never;
const QUANTIZED_FRAME = { frameIdx: 0, timestampMs: 0, detected: true, image: [[0.4761, 0.3125, 0, 1]], world: [[0.1235, 0, 0]] };

function memoryCache() {
  const map = new Map<string, unknown>();
  return { get: (id: string) => map.get(id) as never, set: (id: string, value: unknown) => void map.set(id, value) };
}
