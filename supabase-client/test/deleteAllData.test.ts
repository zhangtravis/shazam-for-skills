import { describe, it, expect, vi } from 'vitest';
import { SupabaseStore } from '../src/SupabaseStore';

const owner = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';

/** A per-table builder, unlike hostedAccess.test.ts's single shared one -
 * this method issues two different SELECTs (video_clips, then
 * pose_extractions) that must return two different result sets, plus a
 * DELETE and a storage.remove, none of which that simpler fixture supports. */
function fixture(opts: {
  clips?: { id: string; skill: string; storage_path?: string | null; role?: string; user_id?: string }[] | null;
  clipsError?: { message: string } | null;
  extractions?: { id: string; clip_id: string; key_frames: Record<string, number> | null }[] | null;
  extractionsError?: { message: string } | null;
  deleteError?: { message: string } | null;
  removeError?: { message: string } | null;
}) {
  // select().eq().eq() applies each filter to the fixture rows, like the
  // database would, so a row the filters exclude is never returned.
  const filters: [string, unknown][] = [];
  const eq = vi.fn((column: string, value: unknown) => {
    filters.push([column, value]);
    const chain = {
      eq,
      then: (resolve: (v: unknown) => unknown) => resolve({
        data: (opts.clips ?? []).filter((row) => filters.every(([c, v]) => ((c === 'user_id' ? row.user_id ?? owner : c === 'role' ? row.role ?? 'attempt' : undefined) === v))),
        error: opts.clipsError ?? null,
      }),
    };
    return chain;
  });
  const inFn = vi.fn();
  // delete().eq('user_id').eq('role'): chainable and awaitable.
  const deleteEq: ReturnType<typeof vi.fn> = vi.fn((..._args: unknown[]) => {
    const result = { error: opts.deleteError ?? null };
    return { eq: deleteEq, then: (resolve: (v: unknown) => unknown) => resolve(result) };
  });
  const del = vi.fn(() => ({ eq: deleteEq }));
  const remove = vi.fn(async (_paths: string[]) => ({ error: opts.removeError ?? null }));
  // Which bucket each remove() went to, so assertions can name the bucket.
  const removedByBucket: Record<string, string[][]> = {};
  const storageFrom = vi.fn((bucket: string) => ({
    remove: (paths: string[]) => { (removedByBucket[bucket] ??= []).push(paths); return remove(paths); },
  }));

  const from = vi.fn((table: string) => {
    if (table === 'video_clips') {
      return {
        select: vi.fn(() => ({ eq })),
        delete: del,
      };
    }
    if (table === 'pose_extractions') {
      return { select: vi.fn(() => ({ in: inFn })) };
    }
    throw new Error(`fixture: unexpected table "${table}"`);
  });
  inFn.mockImplementation(async () => ({ data: opts.extractions ?? [], error: opts.extractionsError ?? null }));

  const store = new SupabaseStore('service', { url: 'https://example.supabase.co', serviceKey: 'test', userId: owner });
  (store as any).client = { from, storage: { from: storageFrom } };
  return { store, from, eq, inFn, del, deleteEq, remove, storageFrom, removedByBucket };
}

describe('deleteAllDataForUser', () => {
  it('requires an owner - never a whole-table delete', async () => {
    const store = new SupabaseStore('service', { url: 'https://example.supabase.co', serviceKey: 'test' });
    await expect(store.deleteAllDataForUser()).rejects.toThrow('requires an owner');
  });

  it('is a no-op, and touches no other table, when the user owns nothing', async () => {
    const f = fixture({ clips: [] });
    expect(await f.store.deleteAllDataForUser()).toEqual({ clipsDeleted: 0 });
    expect(f.eq).toHaveBeenCalledWith('user_id', owner);
    expect(f.inFn).not.toHaveBeenCalled();
    expect(f.del).not.toHaveBeenCalled();
    expect(f.storageFrom).not.toHaveBeenCalled();
  });

  it('deletes every rendered-frames still across every owned clip and extraction, then the rows', async () => {
    const f = fixture({
      clips: [{ id: 'clip-1', skill: 'tennis-forehand' }, { id: 'clip-2', skill: 'golf-iron-swing' }],
      extractions: [
        { id: 'ext-1', clip_id: 'clip-1', key_frames: { ready: 1, contact: 10 } },
        { id: 'ext-2', clip_id: 'clip-2', key_frames: { address: 2 } },
      ],
    });
    expect(await f.store.deleteAllDataForUser()).toEqual({ clipsDeleted: 2 });
    expect(f.inFn).toHaveBeenCalledWith('clip_id', ['clip-1', 'clip-2']);
    expect(f.remove).toHaveBeenCalledWith([
      'tennis-forehand/ext-1/ready.jpg',
      'tennis-forehand/ext-1/ready.clean.jpg',
      'tennis-forehand/ext-1/contact.jpg',
      'tennis-forehand/ext-1/contact.clean.jpg',
      'golf-iron-swing/ext-2/address.jpg',
      'golf-iron-swing/ext-2/address.clean.jpg',
    ]);
    expect(f.deleteEq).toHaveBeenCalledWith('user_id', owner);
  });

  it('deletes the rows even when storage cleanup fails - the row delete is what the caller depends on', async () => {
    const f = fixture({
      clips: [{ id: 'clip-1', skill: 'tennis-forehand' }],
      extractions: [{ id: 'ext-1', clip_id: 'clip-1', key_frames: { ready: 1 } }],
      removeError: { message: 'storage outage' },
    });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await f.store.deleteAllDataForUser()).toEqual({ clipsDeleted: 1 });
    expect(f.deleteEq).toHaveBeenCalledWith('user_id', owner);
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('storage outage'));
    errorSpy.mockRestore();
  });

  it('never calls storage.remove when no extraction has any key frames yet', async () => {
    const f = fixture({
      clips: [{ id: 'clip-1', skill: 'tennis-forehand' }],
      extractions: [{ id: 'ext-1', clip_id: 'clip-1', key_frames: null }],
    });
    await f.store.deleteAllDataForUser();
    expect(f.removedByBucket['rendered-frames']).toBeUndefined();
  });

  it('also deletes each attempt\'s tracks object and uploaded video', async () => {
    const f = fixture({
      clips: [
        { id: 'clip-1', skill: 'tennis-forehand', storage_path: 'tennis-forehand/attempt/clip-1.mov' },
        { id: 'clip-2', skill: 'golf-iron-swing', storage_path: 'golf-iron-swing/attempt/clip-2.mp4' },
      ],
      extractions: [],
    });
    await f.store.deleteAllDataForUser();
    expect(f.removedByBucket['tracks']).toEqual([['tennis-forehand/clip-1.tracks.json.gz', 'golf-iron-swing/clip-2.tracks.json.gz']]);
    expect(f.removedByBucket['video-clips']).toEqual([['tennis-forehand/attempt/clip-1.mov', 'golf-iron-swing/attempt/clip-2.mp4']]);
    expect(f.deleteEq).toHaveBeenCalledWith('user_id', owner);
  });

  it('tolerates an already-deleted video: Storage reports success, rows still go', async () => {
    // Removing a missing object returns no error from Storage.
    const f = fixture({ clips: [{ id: 'clip-1', skill: 'tennis-forehand', storage_path: 'tennis-forehand/attempt/gone.mov' }], extractions: [] });
    expect(await f.store.deleteAllDataForUser()).toEqual({ clipsDeleted: 1 });
    expect(f.deleteEq).toHaveBeenCalledWith('user_id', owner);
  });

  it('still deletes the rows when tracks or video cleanup fails, logging it', async () => {
    const f = fixture({ clips: [{ id: 'clip-1', skill: 'tennis-forehand', storage_path: 'p.mov' }], extractions: [], removeError: { message: 'outage' } });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await f.store.deleteAllDataForUser()).toEqual({ clipsDeleted: 1 });
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('tracks cleanup failed'));
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('video-clips cleanup failed'));
    errorSpy.mockRestore();
  });

  it('skips the video bucket for a clip with no storage path', async () => {
    const f = fixture({ clips: [{ id: 'clip-1', skill: 'tennis-forehand', storage_path: null }], extractions: [] });
    await f.store.deleteAllDataForUser();
    expect(f.removedByBucket['video-clips']).toBeUndefined();
  });

  // Even a reference row that carries this user's user_id is never named.
  it('never names a reference clip, even one carrying the user_id', async () => {
    const f = fixture({
      clips: [
        { id: 'mine', skill: 'tennis-forehand', storage_path: 'tennis-forehand/attempt/mine.mov' },
        { id: 'ref', skill: 'tennis-forehand', role: 'reference', user_id: owner, storage_path: 'tennis-forehand/reference/ref.mov' },
      ],
      extractions: [],
    });
    expect(await f.store.deleteAllDataForUser()).toEqual({ clipsDeleted: 1 });
    expect(f.eq).toHaveBeenCalledWith('role', 'attempt');
    expect(f.deleteEq).toHaveBeenCalledWith('role', 'attempt');
    const named = Object.values(f.removedByBucket).flat(2);
    expect(named).toEqual(['tennis-forehand/mine.tracks.json.gz', 'tennis-forehand/attempt/mine.mov']);
    expect(named.some((path) => path.includes('ref'))).toBe(false);
  });

  it('surfaces a failure listing clips or extractions instead of silently deleting nothing', async () => {
    const listFailure = fixture({ clipsError: { message: 'db down' } });
    await expect(listFailure.store.deleteAllDataForUser()).rejects.toThrow('db down');

    const extractionFailure = fixture({
      clips: [{ id: 'clip-1', skill: 'tennis-forehand' }],
      extractionsError: { message: 'db down' },
    });
    await expect(extractionFailure.store.deleteAllDataForUser()).rejects.toThrow('db down');
    expect(extractionFailure.del).not.toHaveBeenCalled();
  });

  it('surfaces a failure deleting the rows, since a caller must not report success incorrectly', async () => {
    const f = fixture({
      clips: [{ id: 'clip-1', skill: 'tennis-forehand' }],
      extractions: [],
      deleteError: { message: 'db down' },
    });
    await expect(f.store.deleteAllDataForUser()).rejects.toThrow('db down');
  });
});
