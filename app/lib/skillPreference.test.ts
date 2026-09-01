import { beforeEach, describe, expect, it, vi } from 'vitest';

// expo-file-system is native and does not exist off-device. Modelled here as
// a one-file in-memory disk with the same surface skillPreference.ts uses:
// `new File(dir, name)`, `.exists`, `.textSync()`, `.write()`.
const disk = { contents: null as string | null, throwOnRead: false, throwOnWrite: false };

vi.mock('expo-file-system', () => ({
  Paths: { document: 'file:///documents' },
  File: class {
    constructor(_dir: string, _name: string) {}
    get exists() {
      return disk.contents !== null;
    }
    // textSync, not text: File implements Blob, so `text()` is Blob's async
    // one and the sync read is `textSync()`.
    textSync() {
      if (disk.throwOnRead) throw new Error('disk read failed');
      return disk.contents ?? '';
    }
    write(value: string) {
      if (disk.throwOnWrite) throw new Error('disk write failed');
      disk.contents = value;
    }
  },
}));

import { readStoredSkill, resolveInitialSkill, storeSkill } from './skillPreference';

const AVAILABLE = ['basketball-free-throw', 'golf-iron-swing'];

describe('storeSkill / readStoredSkill', () => {
  beforeEach(() => {
    disk.contents = null;
    disk.throwOnRead = false;
    disk.throwOnWrite = false;
    vi.restoreAllMocks();
  });

  it('round-trips the chosen skill', () => {
    storeSkill('golf-iron-swing');
    expect(readStoredSkill()).toBe('golf-iron-swing');
  });

  it('reads null on a first launch, when nothing has been written yet', () => {
    expect(readStoredSkill()).toBeNull();
  });

  it('reads null from a corrupt file rather than throwing into the render', () => {
    disk.contents = '{ this is not json';
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    expect(readStoredSkill()).toBeNull();
  });

  it('reads null from valid JSON of the wrong shape', () => {
    disk.contents = JSON.stringify({ somethingElse: true });
    expect(readStoredSkill()).toBeNull();
  });

  // Best-effort in both directions, same precedent as localVideoStorage.ts: a
  // storage hiccup must never cost a recording or block capture. It is warned
  // about, never swallowed silently.
  it('survives a filesystem failure on read, loudly', () => {
    disk.contents = '"golf-iron-swing"';
    disk.throwOnRead = true;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    expect(readStoredSkill()).toBeNull();
    expect(warn).toHaveBeenCalled();
  });

  it('survives a filesystem failure on write, loudly', () => {
    disk.throwOnWrite = true;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    expect(() => storeSkill('golf-iron-swing')).not.toThrow();
    expect(warn).toHaveBeenCalled();
  });
});

describe('resolveInitialSkill', () => {
  it('uses the stored skill when the server still serves it', () => {
    expect(resolveInitialSkill('golf-iron-swing', AVAILABLE, 'basketball-free-throw')).toBe('golf-iron-swing');
  });

  // A skill leaves GET /v1/skills as soon as its last video_clips row goes -
  // the list is `SELECT DISTINCT skill FROM video_clips`, not the content
  // directory. A stored id must not wedge the picker on something no longer
  // servable, which would fail later and less legibly at getReferenceBand.
  it('drops a stored skill the server no longer lists', () => {
    expect(resolveInitialSkill('tennis-forehand', AVAILABLE, 'basketball-free-throw')).toBe('basketball-free-throw');
  });

  it('falls back to the first available skill when the fallback is gone too', () => {
    expect(resolveInitialSkill('tennis-forehand', ['golf-iron-swing'], 'basketball-free-throw')).toBe('golf-iron-swing');
  });

  it('uses the fallback when nothing has been stored', () => {
    expect(resolveInitialSkill(null, AVAILABLE, 'basketball-free-throw')).toBe('basketball-free-throw');
  });

  // Before GET /v1/skills answers there is no list to validate against, so a
  // stored choice is trusted rather than thrown away - otherwise every cold
  // start would flash the fallback skill before settling.
  it('trusts the stored skill while the available list is still empty', () => {
    expect(resolveInitialSkill('golf-iron-swing', [], 'basketball-free-throw')).toBe('golf-iron-swing');
  });
});
