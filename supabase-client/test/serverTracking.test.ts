/**
 * Server-side tracking: the tracks bucket path, the `tracking` status
 * writer, and reading a gzipped ClipTracks object back. Same fake-builder
 * approach as reanalysisWrite.test.ts - the shape of the call is what
 * matters, and no Supabase is available to these unit tests.
 */
import { gzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { SupabaseStore } from '../src/SupabaseStore';
import { TRACKS_BUCKET, referenceRunReportPath, referenceTracksPath, tracksPath } from '../src/paths';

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

describe('reference re-tracking run paths', () => {
  it('keeps every object of one run in its own skill-scoped folder, apart from attempt tracks', () => {
    expect(referenceTracksPath('tennis-forehand' as never, 'clip-1', 'run-1')).toBe('tennis-forehand/reference-runs/run-1/clip-1.tracks.json.gz');
    expect(referenceRunReportPath('tennis-forehand' as never, 'run-1')).toBe('tennis-forehand/reference-runs/run-1/report.json');
    // A run object can never be mistaken for (or overwrite) an attempt's tracks.
    expect(referenceTracksPath('tennis-forehand' as never, 'clip-1', 'run-1')).not.toBe(tracksPath('tennis-forehand' as never, 'clip-1'));
  });

  it('has no scratch variant: the object the tracker wrote is the one a row references', () => {
    // A fourth argument used to select a ".scratch" object whose parsed tracks
    // were re-serialised into a second one; the tracker's bytes are now stored once.
    expect((referenceTracksPath as (...args: unknown[]) => string)('tennis-forehand', 'clip-1', 'run-1', true))
      .toBe('tennis-forehand/reference-runs/run-1/clip-1.tracks.json.gz');
  });

  it('refuses a clip id or run id that would escape the run folder', () => {
    for (const bad of ['../clip', '', 'clip/name', '.', 'a b']) {
      expect(() => referenceTracksPath('tennis-forehand' as never, bad, 'run')).toThrow(/invalid path segment/);
      expect(() => referenceTracksPath('tennis-forehand' as never, 'clip', bad)).toThrow(/invalid path segment/);
      expect(() => referenceRunReportPath('tennis-forehand' as never, bad)).toThrow(/invalid path segment/);
    }
  });
});

describe('getExtractionLastTimestampsMs', () => {
  /** Records each select and the ids each chunk asked for; answers from `rows`. */
  function sliceClient(rows: Array<{ id: string; lastTimestampMs: unknown }>, error: { message: string } | null = null) {
    const selects: string[] = [];
    const chunks: string[][] = [];
    const client = {
      from: vi.fn(() => ({
        select: vi.fn((columns: string) => {
          selects.push(columns);
          return {
            in: vi.fn(async (_column: string, ids: string[]) => {
              chunks.push(ids);
              return error ? { data: null, error } : { data: rows.filter((row) => ids.includes(row.id)), error: null };
            }),
          };
        }),
      })),
    };
    return { selects, chunks, client };
  }

  it('slices only the last frame timestamp server-side, never the landmarks column itself', async () => {
    const { selects, client } = sliceClient([{ id: 'a', lastTimestampMs: 2566.7 }]);
    expect(await storeWith(client).getExtractionLastTimestampsMs(['a'])).toEqual(new Map([['a', 2566.7]]));
    expect(selects).toEqual(['id, lastTimestampMs:landmarks->-1->timestampMs']);
  });

  it('asks in small chunks, because each row is detoasted server-side to slice it', async () => {
    const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
    const { chunks, client } = sliceClient(ids.map((id, index) => ({ id, lastTimestampMs: index * 1000 })));
    expect((await storeWith(client).getExtractionLastTimestampsMs(ids)).size).toBe(ids.length);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((chunk) => chunk.length <= 3)).toBe(true);
  });

  it('leaves out an extraction with no numeric last timestamp instead of inventing one', async () => {
    const { client } = sliceClient([{ id: 'empty', lastTimestampMs: null }, { id: 'ok', lastTimestampMs: 900 }]);
    expect(await storeWith(client).getExtractionLastTimestampsMs(['empty', 'ok'])).toEqual(new Map([['ok', 900]]));
  });

  it('makes no request for no ids', async () => {
    const { selects, client } = sliceClient([]);
    expect(await storeWith(client).getExtractionLastTimestampsMs([])).toEqual(new Map());
    expect(selects).toEqual([]);
  });

  it('fails loudly on a database error', async () => {
    const { client } = sliceClient([], { message: 'failed to parse select parameter' });
    await expect(storeWith(client).getExtractionLastTimestampsMs(['a'])).rejects.toThrow(/getExtractionLastTimestampsMs.*failed to parse/);
  });
});

describe('startTracking', () => {
  /** A fake of the guarded update: the builder applies the same filters the
   * real query does against one in-memory row, so refusals are behavioural. */
  function trackingClient(row: { id: string; role: string; processing_status: string; user_id?: string | null } | null, error: { message: string } | null = null) {
    const state: { payload?: Record<string, unknown>; eq: Array<[string, unknown]>; allowed?: string[]; owner?: string } = { eq: [] };
    const builder: Record<string, unknown> = {
      update: vi.fn((payload: Record<string, unknown>) => { state.payload = payload; return builder; }),
      eq: vi.fn((column: string, value: unknown) => { state.eq.push([column, value]); return builder; }),
      in: vi.fn((_column: string, values: string[]) => { state.allowed = values; return builder; }),
      or: vi.fn(() => builder),
      select: vi.fn((columns: string) => columns === '*' ? builder : (async () => {
        if (error) return { data: null, error };
        const matches = row !== null
          && state.eq.every(([c, v]) => (row as Record<string, unknown>)[c] === v)
          && (state.allowed === undefined || state.allowed.includes(row.processing_status));
        return { data: matches ? [{ id: row!.id }] : [], error: null };
      })()),
      // getVideoClipById's ownership read: a foreign attempt is invisible to a user-scoped store.
      maybeSingle: vi.fn(async () => ({ data: row && (!state.owner || row.role === 'reference' || row.user_id === state.owner) ? row : null, error: null })),
    };
    return { state, client: { from: vi.fn(() => builder) } };
  }
  const clip = (processing_status: string, role = 'attempt') => ({ id: 'clip-9', role, processing_status, user_id: null });

  it('allows a pending attempt, stamping status, timestamp and clearing the error', async () => {
    const { state, client } = trackingClient(clip('pending'));
    await storeWith(client).startTracking('clip-9');
    expect(state.payload).toMatchObject({ processing_status: 'tracking', processing_error: null });
    expect(Number.isNaN(Date.parse(state.payload!.tracking_started_at as string))).toBe(false);
    expect(state.eq).toContainEqual(['id', 'clip-9']);
    expect(state.eq).toContainEqual(['role', 'attempt']);
  });

  it.each(['analyzing', 'complete'])('refuses a %s clip, which would break submit idempotency', async (status) => {
    const { client } = trackingClient(clip(status));
    await expect(storeWith(client).startTracking('clip-9')).rejects.toThrow(/startTracking\(clip-9\)/);
  });

  // The tracker callback carries no job id, so a late callback from a first
  // job could not be told apart from a retry's: a failed, timed-out or
  // already-tracking attempt is never tracked again under the same id.
  it.each(['error', 'tracking', 'invalid'])('refuses a %s attempt: only a pending attempt is ever tracked', async (status) => {
    const { client } = trackingClient(clip(status));
    await expect(storeWith(client).startTracking('clip-9')).rejects.toThrow(/startTracking\(clip-9\): no attempt in 'pending' status/);
  });

  it('refuses a reference clip', async () => {
    const { client } = trackingClient(clip('pending', 'reference'));
    await expect(storeWith(client).startTracking('clip-9')).rejects.toThrow(/startTracking\(clip-9\)/);
  });

  it('throws on an unknown id', async () => {
    const { client } = trackingClient(null);
    await expect(storeWith(client).startTracking('nope')).rejects.toThrow(/startTracking\(nope\)/);
  });

  it('refuses another user\'s clip on a user-scoped store', async () => {
    const { state, client } = trackingClient({ ...clip('pending'), user_id: 'someone-else' });
    const store = storeWith(client);
    (store as unknown as { userId: string }).userId = 'me';
    state.owner = 'me';
    await expect(store.startTracking('clip-9')).rejects.toThrow(/Attempt not found/);
  });

  it('fails loudly on a database error, naming the clip', async () => {
    const { client } = trackingClient(clip('pending'), { message: 'boom' });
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

describe('failTracking', () => {
  function fake(result: { data: unknown; error: unknown }) {
    const builder = { update: vi.fn(), eq: vi.fn(), or: vi.fn(), select: vi.fn(async () => result) };
    builder.update.mockReturnValue(builder); builder.eq.mockReturnValue(builder); builder.or.mockReturnValue(builder);
    return { builder, store: storeWith({ from: vi.fn(() => builder) }) };
  }

  it('guards timeout writes by tracking status and the observed start time', async () => {
    const { store, builder } = fake({ data: [{ id: 'c' }], error: null });
    const timedOut = { reason: 'tracking_timed_out', message: 'm' };
    expect(await store.failTracking('c', timedOut, { startedAt: 'started' })).toBe(true);
    expect(builder.eq).toHaveBeenCalledWith('processing_status', 'tracking');
    expect(builder.eq).toHaveBeenCalledWith('tracking_started_at', 'started');
    expect(builder.eq).toHaveBeenCalledWith('role', 'attempt');
    expect(builder.or).not.toHaveBeenCalled();
    expect(builder.update).toHaveBeenCalledWith({ processing_status: 'error', processing_error: timedOut });
  });

  // A tracker's own error is a more precise reason than the timeout the
  // poll recorded while waiting for it; nothing else is ever replaced.
  it('can also replace a recorded timeout, and only a timeout, in the same guarded UPDATE', async () => {
    const { store, builder } = fake({ data: [{ id: 'c' }], error: null });
    expect(await store.failTracking('c', { reason: 'tracking_failed', message: 'm' }, { includeTimedOut: true })).toBe(true);
    expect(builder.or).toHaveBeenCalledWith('processing_status.eq.tracking,and(processing_status.eq.error,processing_error->>reason.eq.tracking_timed_out)');
    expect(builder.eq).not.toHaveBeenCalledWith('processing_status', 'tracking');
  });

  it('scopes the write to the owner on a user-scoped store', async () => {
    const { store, builder } = fake({ data: [{ id: 'c' }], error: null });
    (store as unknown as { userId: string }).userId = 'me';
    await store.failTracking('c', { reason: 'tracking_submit_failed', message: 'm' });
    expect(builder.eq).toHaveBeenCalledWith('user_id', 'me');
  });

  it('reports a lost race without changing a completed attempt', async () => {
    const { store } = fake({ data: [], error: null });
    expect(await store.failTracking('c', { reason: 'tracking_failed', message: 'm' })).toBe(false);
  });

  it('surfaces database failure', async () => {
    const { store } = fake({ data: null, error: { message: 'offline' } });
    await expect(store.failTracking('c', { reason: 'tracking_failed', message: 'm' })).rejects.toThrow(/failTracking\(c\).*offline/);
  });
});

describe('recordTrackingProgress', () => {
  function fake(result: { data: unknown; error: unknown }) {
    const builder = { update: vi.fn(), eq: vi.fn(), select: vi.fn(async () => result) };
    builder.update.mockReturnValue(builder); builder.eq.mockReturnValue(builder);
    return { builder, store: storeWith({ from: vi.fn(() => builder) }) };
  }

  it('writes the stage, fraction and report time, only onto an attempt that is still tracking', async () => {
    const { store, builder } = fake({ data: [{ id: 'c' }], error: null });
    expect(await store.recordTrackingProgress('c', { stage: 'body', fraction: 0.42 })).toBe(true);
    const written = builder.update.mock.calls[0]![0] as { tracking_progress: { stage: string; fraction: number; reportedAt: string } };
    expect(written.tracking_progress).toMatchObject({ stage: 'body', fraction: 0.42 });
    expect(Number.isNaN(Date.parse(written.tracking_progress.reportedAt))).toBe(false);
    expect(builder.eq).toHaveBeenCalledWith('id', 'c');
    expect(builder.eq).toHaveBeenCalledWith('role', 'attempt');
    expect(builder.eq).toHaveBeenCalledWith('processing_status', 'tracking');
  });

  it('reports a late progress event, after the attempt moved on, as not written', async () => {
    const { store } = fake({ data: [], error: null });
    expect(await store.recordTrackingProgress('c', { stage: 'upload', fraction: 1 })).toBe(false);
  });

  it('surfaces database failure', async () => {
    const { store } = fake({ data: null, error: { message: 'offline' } });
    await expect(store.recordTrackingProgress('c', { stage: 'body', fraction: 0.1 })).rejects.toThrow(/recordTrackingProgress\(c\).*offline/);
  });
});
