import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ deleted: [] as string[], existing: new Set<string>(), throwOnDelete: false }));

vi.mock('expo-file-system', () => ({
  Directory: class {
    constructor(readonly uri: string) {}
    get exists() { return mocks.existing.has(this.uri); }
    delete() {
      if (mocks.throwOnDelete) throw new Error('disk busy');
      mocks.deleted.push(this.uri);
    }
  },
}));

import { deleteExportedCopy, isExportedCopy } from './exportedClips';

const EXPORT = 'file:///var/Documents/upload-clips/ABC-123/upload.mp4';

beforeEach(() => {
  mocks.deleted = [];
  mocks.existing = new Set(['file:///var/Documents/upload-clips/ABC-123']);
  mocks.throwOnDelete = false;
});

describe('isExportedCopy', () => {
  it('accepts a file inside an upload-clips uuid directory', () => {
    expect(isExportedCopy(EXPORT)).toBe(true);
  });
  it.each([
    'file:///var/Documents/attempts/clip.mov',
    'ph://library-asset/clip.mov',
    'file:///var/Documents/upload-clips/',
    'file:///var/Documents/upload-clips/ABC-123',
  ])('rejects %s', (uri) => {
    expect(isExportedCopy(uri)).toBe(false);
  });
});

describe('deleteExportedCopy', () => {
  it("deletes the export's whole uuid directory", () => {
    expect(deleteExportedCopy(EXPORT)).toBe(true);
    expect(mocks.deleted).toEqual(['file:///var/Documents/upload-clips/ABC-123']);
  });
  it('never deletes the original recording or a library file', () => {
    expect(deleteExportedCopy('file:///var/Documents/attempts/clip.mov')).toBe(false);
    expect(mocks.deleted).toEqual([]);
  });
  it('is a no-op success when the export is already gone', () => {
    mocks.existing.clear();
    expect(deleteExportedCopy(EXPORT)).toBe(true);
    expect(mocks.deleted).toEqual([]);
  });
  it('warns and reports failure instead of throwing when deletion fails', () => {
    mocks.throwOnDelete = true;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(deleteExportedCopy(EXPORT)).toBe(false);
    expect(warn).toHaveBeenCalled();
  });
});
