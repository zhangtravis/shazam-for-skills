/**
 * Server-side tracking: the tracks bucket path, the `tracking` status
 * writer, and reading a gzipped ClipTracks object back. Same fake-builder
 * approach as reanalysisWrite.test.ts - the shape of the call is what
 * matters, and no Supabase is available to these unit tests.
 */
import { gzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { SupabaseStore } from '../src/SupabaseStore';
import { TRACKS_BUCKET, tracksPath } from '../src/paths';

function storeWith(client: unknown): SupabaseStore {
  process.env.SUPABASE_URL ??= 'https://example.supabase.co';
  process.env.SUPABASE_SECRET_KEY ??= 'sb_secret_example';
  const store = new SupabaseStore('service');
  (store as unknown as { client: unknown }).client = client;
  return store;
}

describe('tracksPath', () => {
  it('is stable and skill-scoped', () => {
    expect(TRACKS_BUCKET).toBe('tracks');
    expect(tracksPath('basketball-free-throw' as never, 'clip-1')).toBe('basketball-free-throw/clip-1.tracks.json.gz');
    expect(tracksPath('basketball-free-throw' as never, 'clip-1')).toBe(tracksPath('basketball-free-throw' as never, 'clip-1'));
  });
});

describe('startTracking', () => {
  function updateClient(error: { message: string } | null = null) {
    const state: { payload?: Record<string, unknown>; eq: Array<[string, unknown]> } = { eq: [] };
    const builder: Record<string, unknown> = {
      update: vi.fn((payload: Record<string, unknown>) => { state.payload = payload; return builder; }),
      eq: vi.fn((column: string, value: unknown) => { state.eq.push([column, value]); return Promise.resolve({ error }); }),
    };
    return { state, client: { from: vi.fn(() => builder) } };
  }

  it('sets status and timestamp on the one clip', async () => {
    const { state, client } = updateClient();
    await storeWith(client).startTracking('clip-9');
    expect(state.payload?.processing_status).toBe('tracking');
    expect(Number.isNaN(Date.parse(state.payload!.tracking_started_at as string))).toBe(false);
    expect(state.eq).toEqual([['id', 'clip-9']]);
  });

  it('fails loudly, naming the clip', async () => {
    const { client } = updateClient({ message: 'boom' });
    await expect(storeWith(client).startTracking('clip-9')).rejects.toThrow(/startTracking\(clip-9\).*boom/);
  });
});

describe('downloadTracks', () => {
  const PAYLOAD = { schemaVersion: 1, frames: [{ t: 0 }] };
  function downloadClient(bytes: Uint8Array | null, error: { message: string } | null = null) {
    const download = vi.fn(async () => ({ data: bytes ? new Blob([bytes as BlobPart]) : null, error }));
    return { download, client: { storage: { from: vi.fn(() => ({ download })) } } };
  }

  it('gunzips a gzip object and parses it', async () => {
    const { client, download } = downloadClient(gzipSync(JSON.stringify(PAYLOAD)));
    expect(await storeWith(client).downloadTracks('s/c.tracks.json.gz')).toEqual(PAYLOAD);
    expect(download).toHaveBeenCalledWith('s/c.tracks.json.gz');
  });

  it('reads plain JSON when the bytes are not gzip', async () => {
    const { client } = downloadClient(new TextEncoder().encode(JSON.stringify(PAYLOAD)));
    expect(await storeWith(client).downloadTracks('p')).toEqual(PAYLOAD);
  });

  it('names the path when the download fails', async () => {
    const { client } = downloadClient(null, { message: 'Object not found' });
    await expect(storeWith(client).downloadTracks('s/missing.gz')).rejects.toThrow(/s\/missing\.gz.*Object not found/);
  });

  it('names the path when the gzip bytes are corrupt', async () => {
    const { client } = downloadClient(gzipSync(JSON.stringify(PAYLOAD)).subarray(0, 12));
    await expect(storeWith(client).downloadTracks('s/bad.gz')).rejects.toThrow(/s\/bad\.gz/);
  });

  it('names the path when the JSON is invalid', async () => {
    const { client } = downloadClient(new TextEncoder().encode('{nope'));
    await expect(storeWith(client).downloadTracks('s/junk')).rejects.toThrow(/s\/junk/);
  });
});

describe('extraction tracking columns', () => {
  const INPUT = {
    clipId: 'c', fps: 30, canonicalYawDegrees: 0, shootingSide: 'right', keyFrames: {}, features: {}, landmarks: [],
    extractionSource: 'gpu_server', tracksPath: 's/c.tracks.json.gz', phaseSeekMs: { release: 1200 },
    trackerVersion: 'tracker-1', gpuSeconds: 3.5,
  } as unknown as Parameters<SupabaseStore['createPoseExtraction']>[0];

  function insertClient() {
    const state: { row?: Record<string, unknown> } = {};
    const builder: Record<string, unknown> = {
      insert: vi.fn((row: Record<string, unknown>) => { state.row = row; return builder; }),
      select: vi.fn(() => builder),
      single: vi.fn(async () => ({ data: { id: 'e' }, error: null })),
    };
    return { state, client: { from: vi.fn(() => builder) } };
  }

  it('createPoseExtraction writes the four new columns', async () => {
    const { state, client } = insertClient();
    await storeWith(client).createPoseExtraction(INPUT);
    expect(state.row).toMatchObject({
      extraction_source: 'gpu_server', tracks_path: 's/c.tracks.json.gz',
      phase_seek_ms: { release: 1200 }, tracker_version: 'tracker-1', gpu_seconds: 3.5,
    });
  });

  it('createPoseExtraction writes null for them when absent', async () => {
    const { state, client } = insertClient();
    const { tracksPath: _t, phaseSeekMs: _p, trackerVersion: _v, gpuSeconds: _g, ...legacy } = INPUT as unknown as Record<string, unknown>;
    await storeWith(client).createPoseExtraction(legacy as never);
    expect(state.row).toMatchObject({ tracks_path: null, phase_seek_ms: null, tracker_version: null, gpu_seconds: null });
  });

  it('submitExtractionAndEnqueue forwards the four new keys in the RPC payload', async () => {
    let args: { payload: Record<string, unknown> } | undefined;
    const builder = { select: vi.fn(async () => ({ data: { id: 'e' }, error: null })) };
    const client = { rpc: vi.fn((_n: string, a: { payload: Record<string, unknown> }) => { args = a; return builder; }) };
    const store = storeWith(client);
    (store as unknown as { userId: string }).userId = 'u';
    await store.submitExtractionAndEnqueue(INPUT);
    expect(args!.payload).toMatchObject({
      tracksPath: 's/c.tracks.json.gz', phaseSeekMs: { release: 1200 }, trackerVersion: 'tracker-1', gpuSeconds: 3.5,
    });
  });
});
