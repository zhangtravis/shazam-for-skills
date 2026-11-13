import { beforeEach, describe, expect, it, vi } from 'vitest';

// expo-file-system mock - supports both new File(uri) and new File(dir, name)
const disk = {
  contents: null as string | null,
  throwOnRead: false,
  throwOnWrite: false,
  fileExists: new Map<string, boolean>(),
};

const dirsDeleted: string[] = [];
vi.mock('expo-file-system', () => ({
  Directory: class {
    constructor(readonly uri: string) {}
    get exists() { return true; }
    delete() { dirsDeleted.push(this.uri); }
  },
  Paths: { document: 'file:///documents' },
  File: class {
    constructor(dirOrUri: string, name?: string) {
      // Support both new File(dir, name) and new File(uri) forms
      this.uri = name ? `${dirOrUri}/${name}` : dirOrUri;
    }
    uri: string;
    get exists() {
      // If this specific URI is in the fileExists map, return that explicit value
      if (disk.fileExists.has(this.uri)) {
        return disk.fileExists.get(this.uri)!;
      }
      // Default: the replays.json file exists iff disk.contents is non-null;
      // video files exist by default unless explicitly marked as non-existent
      return this.uri.includes('replays.json') ? disk.contents !== null : true;
    }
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

import { saveReplay, readReplay, MAX_REPLAYS, type ReplayEntry } from './replayStore';

describe('replayStore', () => {
  beforeEach(() => {
    disk.contents = null;
    disk.throwOnRead = false;
    disk.throwOnWrite = false;
    disk.fileExists.clear();
    vi.restoreAllMocks();
  });

  it('saveReplay and readReplay round-trip videoUri and phaseSeekMs', () => {
    const entry = {
      videoUri: 'file:///video.mp4',
      phaseSeekMs: { setup: 100, action: 500, finish: 1200 },
    };
    saveReplay('attempt-1', entry);
    const read = readReplay('attempt-1');
    expect(read).not.toBeNull();
    expect(read!.videoUri).toBe(entry.videoUri);
    expect(read!.phaseSeekMs).toEqual(entry.phaseSeekMs);
  });

  it('readReplay returns null and console.warns when the video File(...).exists is false', () => {
    const entry = {
      videoUri: 'file:///missing-video.mp4',
      phaseSeekMs: { setup: 100 },
    };
    saveReplay('attempt-1', entry);
    // Mark the video file as not existing
    disk.fileExists.set('file:///missing-video.mp4', false);

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const read = readReplay('attempt-1');

    expect(read).toBeNull();
    expect(warn).toHaveBeenCalled();
  });

  it('saving MAX_REPLAYS + 1 entries drops the oldest (by savedAt)', () => {
    // Spy on Date.now to control savedAt values
    const nowSpy = vi.spyOn(Date, 'now');

    // Add MAX_REPLAYS + 1 entries with increasing timestamps
    for (let i = 0; i < MAX_REPLAYS + 1; i++) {
      nowSpy.mockReturnValueOnce(1000 + i * 100); // 1000, 1100, 1200, etc.
      const entry = {
        videoUri: `file:///video-${i}.mp4`,
        phaseSeekMs: { setup: 100 + i },
      };
      disk.fileExists.set(`file:///video-${i}.mp4`, true);
      saveReplay(`attempt-${i}`, entry);
    }

    // The oldest (attempt-0 with savedAt=1000) should be gone
    expect(readReplay('attempt-0')).toBeNull();
    // The newest (attempt-50 with savedAt=6000) should exist
    expect(readReplay(`attempt-${MAX_REPLAYS}`)).not.toBeNull();
  });

  it('corrupt JSON file makes readReplay return null with console.warn', () => {
    // Set up a corrupt JSON file
    disk.contents = '{ this is not json';

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const read = readReplay('attempt-1');

    expect(read).toBeNull();
    expect(warn).toHaveBeenCalled();
  });

  it('readReplay("unknown") returns null with no warning', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const read = readReplay('unknown');

    expect(read).toBeNull();
    expect(warn).not.toHaveBeenCalled();
  });

  describe('exported clip cleanup', () => {
    const exported = (id: string) => `file:///Documents/upload-clips/${id}/upload.mp4`;

    beforeEach(() => { dirsDeleted.length = 0; });

    it('keeps only the latest exported copy a replay points at', () => {
      saveReplay('a1', { videoUri: exported('U1'), phaseSeekMs: {} });
      saveReplay('a2', { videoUri: exported('U2'), phaseSeekMs: {} });
      expect(dirsDeleted).toEqual(['file:///Documents/upload-clips/U1']);
      expect(readReplay('a2')).not.toBeNull();
    });

    it('never deletes a non-exported file the index points at', () => {
      saveReplay('a1', { videoUri: 'file:///Documents/attempts/clip.mov', phaseSeekMs: {} });
      saveReplay('a2', { videoUri: exported('U2'), phaseSeekMs: {} });
      expect(dirsDeleted).toEqual([]);
    });

    it('does not delete the file the new entry itself points at', () => {
      saveReplay('a1', { videoUri: exported('U1'), phaseSeekMs: {} });
      saveReplay('a1', { videoUri: exported('U1'), phaseSeekMs: { setup: 1 } });
      expect(dirsDeleted).toEqual([]);
    });
  });
});
