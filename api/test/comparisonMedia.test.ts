import { describe, expect, it, vi } from 'vitest';
import { cleanFramePath, renderedFramePath, type SupabaseStore } from 'supabase-client';
import { cleanStillUrls, phaseVisibility } from '../src/comparisonMedia';
describe('clean comparison media', () => {
  it('uses a separate extraction-scoped path', () => {
    expect(cleanFramePath('tennis-forehand', 'e', 'contact')).toBe('tennis-forehand/e/contact.clean.jpg');
    expect(renderedFramePath('tennis-forehand', 'e', 'contact')).toBe('tennis-forehand/e/contact.jpg');
  });
  it('signs only existing clean images and versions their cache keys', async () => {
    const path = cleanFramePath('tennis-forehand', 'e', 'contact');
    const store = { getStorageObjectVersions: vi.fn(async () => new Map([[path, 'v1']])), createSignedUrls: vi.fn(async () => new Map([[path, 'signed-url']])) };
    expect(await cleanStillUrls(store as unknown as SupabaseStore, 'tennis-forehand', 'e', { contact: 1, finish: 2 })).toEqual({ contact: 'signed-url#v=v1', finish: null });
    expect(store.createSignedUrls).toHaveBeenCalledWith('rendered-frames', [path], 3600);
  });
  it('does not sign nonexistent images, and surfaces storage failures', async () => {
    const store = { getStorageObjectVersions: vi.fn(async () => new Map()), createSignedUrls: vi.fn() };
    expect(await cleanStillUrls(store as unknown as SupabaseStore, 'golf-iron-swing', 'e', { impact: 1 })).toEqual({ impact: null });
    expect(store.createSignedUrls).not.toHaveBeenCalled();
    store.getStorageObjectVersions.mockRejectedValueOnce(new Error('storage unavailable'));
    await expect(cleanStillUrls(store as unknown as SupabaseStore, 'golf-iron-swing', 'e', {})).rejects.toThrow('storage unavailable');
  });
  it('preserves confidence while omitting undetected phases', () => {
    expect(phaseVisibility({ contact: [[.2,.3,0,.7],[.1,.1,0,NaN]], finish: null })).toEqual({ contact: [.7,0] });
  });
});
