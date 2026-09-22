import { describe, it, expect, vi } from 'vitest';
import { SupabaseStore } from '../src/SupabaseStore';

const owner = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';

/** A per-table builder, unlike hostedAccess.test.ts's single shared one -
 * this method issues two different SELECTs (video_clips, then
 * pose_extractions) that must return two different result sets, plus a
 * DELETE and a storage.remove, none of which that simpler fixture supports. */
function fixture(opts: {
  clips?: { id: string; skill: string }[] | null;
  clipsError?: { message: string } | null;
  extractions?: { id: string; clip_id: string; key_frames: Record<string, number> | null }[] | null;
  extractionsError?: { message: string } | null;
  deleteError?: { message: string } | null;
  removeError?: { message: string } | null;
}) {
  const eq = vi.fn();
  const inFn = vi.fn();
  const deleteEq = vi.fn(async () => ({ error: opts.deleteError ?? null }));
  const del = vi.fn(() => ({ eq: deleteEq }));
  const remove = vi.fn(async () => ({ error: opts.removeError ?? null }));
  const storageFrom = vi.fn(() => ({ remove }));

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
  eq.mockImplementation(async () => ({ data: opts.clips ?? [], error: opts.clipsError ?? null }));
  inFn.mockImplementation(async () => ({ data: opts.extractions ?? [], error: opts.extractionsError ?? null }));

  const store = new SupabaseStore('service', { url: 'https://example.supabase.co', serviceKey: 'test', userId: owner });
  (store as any).client = { from, storage: { from: storageFrom } };
  return { store, from, eq, inFn, del, deleteEq, remove, storageFrom };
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
    expect(f.storageFrom).not.toHaveBeenCalled();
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
