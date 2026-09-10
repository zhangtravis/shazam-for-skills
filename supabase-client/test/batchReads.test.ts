/**
 * `GET /v1/attempts?skill=...` cost 176 Supabase round trips for 21 attempts -
 * 110 of them `createSignedUrl`, one per still. These are the batch reads that
 * collapse it. Same fake-builder approach as poseExtractionSummary.test.ts:
 * what matters is the SHAPE of the call, which no integration test can see.
 */
import { describe, expect, it, vi } from 'vitest';
import { SupabaseStore } from '../src/SupabaseStore';

function storeWith(client: unknown): SupabaseStore {
  process.env.SUPABASE_URL ??= 'https://example.supabase.co';
  process.env.SUPABASE_SECRET_KEY ??= 'sb_secret_example';
  const store = new SupabaseStore('service');
  (store as unknown as { client: unknown }).client = client;
  return store;
}

function tableClient(rows: unknown[]) {
  const state: { inColumn?: string; inValues?: unknown[] } = {};
  const builder: Record<string, unknown> = {
    select: vi.fn(() => builder),
    in: vi.fn((column: string, values: unknown[]) => {
      state.inColumn = column;
      state.inValues = values;
      return builder;
    }),
    order: vi.fn(async () => ({ data: rows, error: null })),
    then: undefined,
  };
  return { state, builder, client: { from: vi.fn(() => builder) } };
}

function storageClient(results: Array<{ path: string; signedUrl?: string; error?: string | null }>) {
  const createSignedUrls = vi.fn(async () => ({ data: results, error: null }));
  return { createSignedUrls, client: { storage: { from: vi.fn(() => ({ createSignedUrls })) } } };
}

describe('createSignedUrls', () => {
  it('signs every path in ONE call and keys the result by path', async () => {
    const { createSignedUrls, client } = storageClient([
      { path: 'a/setup.png', signedUrl: 'https://signed/a', error: null },
      { path: 'a/dip.png', signedUrl: 'https://signed/b', error: null },
    ]);

    const urls = await storeWith(client).createSignedUrls('rendered-frames', ['a/setup.png', 'a/dip.png'], 3600);

    expect(createSignedUrls).toHaveBeenCalledTimes(1);
    expect(urls.get('a/setup.png')).toBe('https://signed/a');
    expect(urls.get('a/dip.png')).toBe('https://signed/b');
  });

  // A still is legitimately absent for an undetected key frame, and the
  // plural API reports that PER ITEM rather than failing the whole call
  // (verified against real storage). Preserving the old per-path null is
  // what keeps "Not detected" a normal outcome instead of a 500.
  it('maps a missing object to null without failing the others', async () => {
    const { client } = storageClient([
      { path: 'a/setup.png', signedUrl: 'https://signed/a', error: null },
      { path: 'a/gone.png', signedUrl: undefined, error: 'Either the object does not exist or you do not have access to it' },
    ]);

    const urls = await storeWith(client).createSignedUrls('rendered-frames', ['a/setup.png', 'a/gone.png'], 3600);

    expect(urls.get('a/setup.png')).toBe('https://signed/a');
    expect(urls.get('a/gone.png')).toBeNull();
  });

  it('makes no network call at all for an empty path list', async () => {
    const { createSignedUrls, client } = storageClient([]);

    const urls = await storeWith(client).createSignedUrls('rendered-frames', [], 3600);

    expect(createSignedUrls).not.toHaveBeenCalled();
    expect(urls.size).toBe(0);
  });
});

function uploadUrlClient() {
  const createSignedUploadUrl = vi.fn(async () => ({ data: { signedUrl: 'https://signed' }, error: null }));
  return { createSignedUploadUrl, client: { storage: { from: vi.fn(() => ({ createSignedUploadUrl })) } } };
}

describe('createSignedUploadUrl', () => {
  it('asks for an upsert-capable URL when told to, so pass 2 can overwrite pass 1', async () => {
    const { createSignedUploadUrl, client } = uploadUrlClient();

    await storeWith(client).createSignedUploadUrl('rendered-frames', 'skill/extraction/setup.png', { upsert: true });

    expect(createSignedUploadUrl).toHaveBeenCalledWith('skill/extraction/setup.png', { upsert: true });
  });

  it('defaults to a non-upsert URL, so an accidental double-write still fails loudly', async () => {
    const { createSignedUploadUrl, client } = uploadUrlClient();

    await storeWith(client).createSignedUploadUrl('video-clips', 'a/b/c.mov');

    expect(createSignedUploadUrl).toHaveBeenCalledWith('a/b/c.mov', undefined);
  });
});

describe('getLatestPoseExtractionSummariesForClips', () => {
  it('fetches every clip in one query and keeps only the newest per clip', async () => {
    const { state, client } = tableClient([
      { id: 'newest-1', clip_id: 'clip-1', created_at: '2026-08-03T00:00:00Z' },
      { id: 'older-1', clip_id: 'clip-1', created_at: '2026-08-01T00:00:00Z' },
      { id: 'only-2', clip_id: 'clip-2', created_at: '2026-08-02T00:00:00Z' },
    ]);

    const byClip = await storeWith(client).getLatestPoseExtractionSummariesForClips(['clip-1', 'clip-2']);

    expect(state.inColumn).toBe('clip_id');
    expect(state.inValues).toEqual(['clip-1', 'clip-2']);
    expect(byClip.get('clip-1')?.id).toBe('newest-1');
    expect(byClip.get('clip-2')?.id).toBe('only-2');
  });

  it('makes no query for an empty clip list', async () => {
    const { client } = tableClient([]);

    const byClip = await storeWith(client).getLatestPoseExtractionSummariesForClips([]);

    expect(client.from).not.toHaveBeenCalled();
    expect(byClip.size).toBe(0);
  });
});

describe('getVideoClipsByIds', () => {
  it('fetches every clip in one query, keyed by id', async () => {
    const { state, client } = tableClient([
      { id: 'clip-1', skill: 'golf-iron-swing' },
      { id: 'clip-2', skill: 'golf-iron-swing' },
    ]);

    const byId = await storeWith(client).getVideoClipsByIds(['clip-1', 'clip-2']);

    expect(state.inColumn).toBe('id');
    expect(byId.get('clip-1')?.skill).toBe('golf-iron-swing');
    expect(byId.size).toBe(2);
  });
});
