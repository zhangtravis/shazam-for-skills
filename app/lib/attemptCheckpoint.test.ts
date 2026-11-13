import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ deleteExportedCopy: vi.fn() }));
vi.mock('./exportedClips', () => ({ deleteExportedCopy: mocks.deleteExportedCopy }));

import { attemptCheckpointFor, discardAttempt, emptyCheckpoint, releaseCheckpointUpload } from './attemptCheckpoint';

beforeEach(() => mocks.deleteExportedCopy.mockReset());

const upload = { uri: 'file:///clip.mov', mimeType: 'video/quicktime', bytes: 1_000, exported: false, durationMs: 4_000 };

describe('attemptCheckpointFor', () => {
  it('keeps everything a retry of the same clip can reuse', () => {
    const current = { ...emptyCheckpoint('file:///clip.mov'), skill: 'tennis-forehand', upload, attemptId: 'a1', uploaded: true, submitted: false };
    expect(attemptCheckpointFor(current, 'file:///clip.mov')).toBe(current);
  });

  // A retake or a fresh library pick must never inherit another clip's
  // attempt: its upload would land on the wrong attempt's video object.
  it('starts clean for a different clip', () => {
    const current = { ...emptyCheckpoint('file:///first.mov'), skill: 'tennis-forehand', upload, attemptId: 'a1', uploaded: true, submitted: true };
    expect(attemptCheckpointFor(current, 'file:///second.mov')).toEqual({ videoUri: 'file:///second.mov', uploaded: false, submitted: false });
  });
});

describe('discardAttempt', () => {
  // Ruling R20: a failed attempt is never re-tracked, so the next try needs a
  // new attempt and a new upload. The skill was already decided for this clip
  // and the prepared file is still valid, so neither is asked for again.
  it('forgets the attempt and its progress but keeps the skill and the prepared upload', () => {
    const checkpoint = { ...emptyCheckpoint('file:///clip.mov'), skill: 'tennis-forehand', upload, attemptId: 'a1', uploaded: true, submitted: true };
    discardAttempt(checkpoint);
    expect(checkpoint).toEqual({ videoUri: 'file:///clip.mov', skill: 'tennis-forehand', upload, uploaded: false, submitted: false });
  });
});

const exportedUpload = { ...upload, uri: 'file:///Documents/upload-clips/U1/upload.mp4', exported: true };

describe('releaseCheckpointUpload', () => {
  it('deletes the exported copy on retake', () => {
    const checkpoint = { ...emptyCheckpoint('file:///clip.mov'), upload: exportedUpload };
    releaseCheckpointUpload(checkpoint);
    expect(mocks.deleteExportedCopy).toHaveBeenCalledWith(exportedUpload.uri);
    expect(checkpoint.upload).toBeUndefined();
  });

  it("never deletes the user's original recording", () => {
    const checkpoint = { ...emptyCheckpoint('file:///clip.mov'), upload };
    releaseCheckpointUpload(checkpoint);
    expect(mocks.deleteExportedCopy).not.toHaveBeenCalled();
  });

  it('does nothing for a checkpoint that never prepared an upload', () => {
    releaseCheckpointUpload(emptyCheckpoint('file:///clip.mov'));
    expect(mocks.deleteExportedCopy).not.toHaveBeenCalled();
  });
});

describe('abandoning a clip for another', () => {
  it('deletes the old clip export when a different clip is chosen', () => {
    const current = { ...emptyCheckpoint('file:///first.mov'), upload: exportedUpload };
    attemptCheckpointFor(current, 'file:///second.mov');
    expect(mocks.deleteExportedCopy).toHaveBeenCalledWith(exportedUpload.uri);
  });

  it('keeps the export while the same clip can still be resumed', () => {
    const current = { ...emptyCheckpoint('file:///first.mov'), upload: exportedUpload };
    attemptCheckpointFor(current, 'file:///first.mov');
    expect(mocks.deleteExportedCopy).not.toHaveBeenCalled();
  });

  it('keeps the export after discardAttempt, since a new attempt reuses it', () => {
    const checkpoint = { ...emptyCheckpoint('file:///first.mov'), upload: exportedUpload, attemptId: 'a1' };
    discardAttempt(checkpoint);
    expect(mocks.deleteExportedCopy).not.toHaveBeenCalled();
    expect(checkpoint.upload).toBe(exportedUpload);
  });
});
