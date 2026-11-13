import { beforeEach, describe, expect, it, vi } from 'vitest';
import { appUpdateRequiredMessage } from './appUpdateRequired';

const mocks = vi.hoisted(() => ({
  sizes: {} as Record<string, number>,
  deleted: [] as string[],
  native: {
    probeVideo: vi.fn(),
    exportForUpload: vi.fn() as ReturnType<typeof vi.fn> | undefined,
  },
  getVideoUploadUrl: vi.fn(),
  uploadFile: vi.fn(),
}));

vi.mock('../modules/pose-extractor/src/PoseExtractorModule', () => ({ default: mocks.native }));
vi.mock('expo-file-system', () => ({
  File: class {
    constructor(readonly uri: string) {}
    get size() { return mocks.sizes[this.uri] ?? 0; }
    get exists() { return this.uri in mocks.sizes; }
    delete() { mocks.deleted.push(this.uri); delete mocks.sizes[this.uri]; }
  },
}));
vi.mock('./api', () => ({ getVideoUploadUrl: mocks.getVideoUploadUrl }));
vi.mock('./upload', () => ({ uploadFile: mocks.uploadFile }));

import {
  CLIP_TOO_LONG_MESSAGE, EXPORT_THRESHOLD_BYTES, MAX_LONG_EDGE_PX, MAX_UPLOAD_BYTES,
  clipTooLongMessage, ensurePreparedUpload, needsExport, prepareUpload, uploadAttemptVideo,
} from './videoUpload';

const MB = 1024 * 1024;
const ORIGINAL = 'file:///Documents/attempts/clip.mov';
const EXPORTED = 'file:///tmp/ABC/upload.mp4';

beforeEach(() => {
  mocks.sizes = { [ORIGINAL]: 20 * MB };
  mocks.deleted = [];
  mocks.native.probeVideo = vi.fn().mockResolvedValue({ widthPx: 1280, heightPx: 720, durationMs: 6_000 });
  mocks.native.exportForUpload = vi.fn(async () => {
    mocks.sizes[EXPORTED] = 12 * MB;
    return EXPORTED;
  });
  mocks.getVideoUploadUrl.mockReset().mockResolvedValue({ uploadUrl: 'https://storage.example/upload/sign/video-clips/x.mov?token=t' });
  mocks.uploadFile.mockReset().mockResolvedValue(undefined);
});

describe('upload limits', () => {
  it('match the video-clips bucket and the tracker decode cap', () => {
    expect(MAX_UPLOAD_BYTES).toBe(50 * MB);
    expect(EXPORT_THRESHOLD_BYTES).toBe(45 * MB);
    expect(MAX_LONG_EDGE_PX).toBe(1920);
  });
});

describe('needsExport', () => {
  it('leaves a 720p clip under the size threshold alone', () => {
    expect(needsExport({ bytes: 20 * MB, widthPx: 1280, heightPx: 720 })).toBe(false);
  });

  it('exports anything larger than 1080p, in either orientation', () => {
    expect(needsExport({ bytes: 20 * MB, widthPx: 2560, heightPx: 1440 })).toBe(true);
    expect(needsExport({ bytes: 20 * MB, widthPx: 2160, heightPx: 3840 })).toBe(true);
  });

  // The long edge, not the short one: a portrait 1080x1920 clip is 1080p.
  it('keeps a 1080p clip whether it is landscape or portrait', () => {
    expect(needsExport({ bytes: 20 * MB, widthPx: 1920, heightPx: 1080 })).toBe(false);
    expect(needsExport({ bytes: 20 * MB, widthPx: 1080, heightPx: 1920 })).toBe(false);
  });

  it('exports a clip of 1080p or less once it is over 45 MB', () => {
    expect(needsExport({ bytes: EXPORT_THRESHOLD_BYTES, widthPx: 1280, heightPx: 720 })).toBe(false);
    expect(needsExport({ bytes: EXPORT_THRESHOLD_BYTES + 1, widthPx: 1280, heightPx: 720 })).toBe(true);
  });
});

describe('prepareUpload', () => {
  it('uploads the original file when no export is needed', async () => {
    await expect(prepareUpload(ORIGINAL)).resolves.toEqual({
      uri: ORIGINAL, mimeType: 'video/quicktime', bytes: 20 * MB, exported: false, durationMs: 6_000,
    });
    expect(mocks.native.exportForUpload).not.toHaveBeenCalled();
  });

  it('exports a clip larger than 1080p to 1080p before upload', async () => {
    mocks.native.probeVideo = vi.fn().mockResolvedValue({ widthPx: 3840, heightPx: 2160, durationMs: 9_000 });
    await expect(prepareUpload(ORIGINAL)).resolves.toEqual({
      uri: EXPORTED, mimeType: 'video/mp4', bytes: 12 * MB, exported: true, durationMs: 9_000,
    });
    expect(mocks.native.exportForUpload).toHaveBeenCalledWith(ORIGINAL, MAX_LONG_EDGE_PX);
  });

  it('exports a 720p clip that is over 45 MB', async () => {
    mocks.sizes[ORIGINAL] = 48 * MB;
    await expect(prepareUpload(ORIGINAL)).resolves.toMatchObject({ uri: EXPORTED, exported: true });
  });

  it('refuses a clip that is still over 50 MB after export, as too long', async () => {
    mocks.sizes[ORIGINAL] = 90 * MB;
    mocks.native.exportForUpload = vi.fn(async () => {
      mocks.sizes[EXPORTED] = MAX_UPLOAD_BYTES + 1;
      return EXPORTED;
    });
    const error = await prepareUpload(ORIGINAL).then(() => null, (err: unknown) => err);
    expect(clipTooLongMessage(error)).toBe(CLIP_TOO_LONG_MESSAGE);
    // The export is scratch nobody will upload; the original is the athlete's.
    expect(mocks.deleted).toEqual([EXPORTED]);
  });

  it('says what to do about a clip too long to upload', () => {
    expect(CLIP_TOO_LONG_MESSAGE).toMatch(/too long/);
    expect(CLIP_TOO_LONG_MESSAGE).toMatch(/Trim/);
    expect(clipTooLongMessage(new Error('offline'))).toBeNull();
  });

  // New JavaScript on an older development build: the native half is missing,
  // and "check your connection" would send someone retrying forever.
  it('asks for an app update when the installed build cannot export', async () => {
    mocks.native.exportForUpload = undefined;
    const error = await prepareUpload(ORIGINAL).then(() => null, (err: unknown) => err);
    expect(appUpdateRequiredMessage(error)).toMatch(/Update the app/);
  });
});

describe('ensurePreparedUpload', () => {
  it('reuses an earlier preparation of the same clip', async () => {
    const prepared = await prepareUpload(ORIGINAL);
    mocks.native.probeVideo.mockClear();
    await expect(ensurePreparedUpload(ORIGINAL, prepared)).resolves.toBe(prepared);
    expect(mocks.native.probeVideo).not.toHaveBeenCalled();
  });

  // An export lives in the OS temp directory, which iOS may purge between a
  // failure and the retry.
  it('exports again when an earlier export has been purged', async () => {
    mocks.native.probeVideo = vi.fn().mockResolvedValue({ widthPx: 3840, heightPx: 2160, durationMs: 9_000 });
    const prepared = await prepareUpload(ORIGINAL);
    delete mocks.sizes[EXPORTED];
    await expect(ensurePreparedUpload(ORIGINAL, prepared)).resolves.toMatchObject({ uri: EXPORTED, exported: true });
    expect(mocks.native.exportForUpload).toHaveBeenCalledTimes(2);
  });
});

describe('uploadAttemptVideo', () => {
  it("uploads the clip to the attempt's signed URL with its real type, reporting progress", async () => {
    const progress: number[] = [];
    mocks.uploadFile.mockImplementation(async (_uri: string, _url: string, _type: string, onProgress: (f: number) => void) => {
      onProgress(0.5);
      onProgress(1);
    });
    await uploadAttemptVideo('attempt-1', ORIGINAL, (fraction) => progress.push(fraction));
    expect(mocks.getVideoUploadUrl).toHaveBeenCalledWith('attempt-1');
    expect(mocks.uploadFile).toHaveBeenCalledWith(ORIGINAL, 'https://storage.example/upload/sign/video-clips/x.mov?token=t', 'video/quicktime', expect.any(Function));
    expect(progress).toEqual([0.5, 1]);
  });

  // The URL is an upsert to the attempt's one object, so asking again on a
  // retry overwrites the same object rather than adding a second one.
  it('asks for a fresh signed URL on every call', async () => {
    await uploadAttemptVideo('attempt-1', EXPORTED, () => {});
    await uploadAttemptVideo('attempt-1', EXPORTED, () => {});
    expect(mocks.getVideoUploadUrl).toHaveBeenCalledTimes(2);
    expect(mocks.uploadFile).toHaveBeenLastCalledWith(EXPORTED, expect.any(String), 'video/mp4', expect.any(Function));
  });
});

describe('preparation failures and exact-file retries', () => {
  it('fails before probing when the original is missing', async () => {
    delete mocks.sizes[ORIGINAL];
    await expect(prepareUpload(ORIGINAL)).rejects.toThrow(/missing/);
    expect(mocks.native.probeVideo).not.toHaveBeenCalled();
  });

  it('rejects unusable video metadata', async () => {
    mocks.native.probeVideo.mockResolvedValue({ widthPx: 0, heightPx: 720, durationMs: Number.NaN });
    await expect(prepareUpload(ORIGINAL)).rejects.toThrow(/dimensions or duration/);
  });

  it('uses the exported duration for classification', async () => {
    mocks.native.probeVideo.mockResolvedValueOnce({ widthPx: 3840, heightPx: 2160, durationMs: 9000 })
      .mockResolvedValueOnce({ widthPx: 1920, heightPx: 1080, durationMs: 8967 });
    await expect(prepareUpload(ORIGINAL)).resolves.toMatchObject({ durationMs: 8967 });
    expect(mocks.native.probeVideo).toHaveBeenLastCalledWith(EXPORTED);
  });

  it('never silently replaces an already uploaded file with a different export', async () => {
    mocks.sizes[ORIGINAL] = 48 * MB;
    const prepared = await prepareUpload(ORIGINAL);
    delete mocks.sizes[EXPORTED];
    await expect(ensurePreparedUpload(ORIGINAL, prepared, true)).rejects.toMatchObject({ name: 'MissingUploadedVideo', message: 'The uploaded local video is missing. Record or choose the clip again.' });
    expect(mocks.native.exportForUpload).toHaveBeenCalledOnce();
  });
});
