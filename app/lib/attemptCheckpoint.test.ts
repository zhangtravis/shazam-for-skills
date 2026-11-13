import { describe, expect, it } from 'vitest';
import { attemptCheckpointFor, discardAttempt, emptyCheckpoint } from './attemptCheckpoint';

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
