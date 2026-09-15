import { describe, expect, it } from 'vitest';
import { stillSource } from './stillSource';

const base = 'https://p.supabase.co/storage/v1/object/sign/rendered-frames/golf-iron-swing/e1/top.jpg';

describe('stillSource', () => {
  it('gives two signings of the same unchanged still the same cache key', () => {
    const first = stillSource(`${base}?token=aaa#v=100`);
    const second = stillSource(`${base}?token=bbb#v=100`);
    expect(first.cacheKey).toBeDefined();
    expect(first.cacheKey).toBe(second.cacheKey);
  });

  // The base skeleton is overwritten in place by the flaw callout; a cache
  // key that ignored the write would pin the athlete to the old image.
  it('changes the cache key when the still is rewritten in place', () => {
    expect(stillSource(`${base}?token=aaa#v=100`).cacheKey).not.toBe(stillSource(`${base}?token=aaa#v=200`).cacheKey);
  });

  it('keeps different stills apart', () => {
    const other = base.replace('top.jpg', 'impact.jpg');
    expect(stillSource(`${base}?token=a#v=1`).cacheKey).not.toBe(stillSource(`${other}?token=a#v=1`).cacheKey);
  });

  it('loads the URL unchanged', () => {
    expect(stillSource(`${base}?token=a#v=1`).uri).toBe(`${base}?token=a#v=1`);
  });

  it('sets no cache key for an unversioned URL from an older server', () => {
    expect(stillSource(`${base}?token=a`)).toEqual({ uri: `${base}?token=a` });
  });
});
