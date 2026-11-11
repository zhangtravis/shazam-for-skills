import { describe, expect, it } from 'vitest';
import { TracksFormatError, parseClipTracks } from '../src/tracks';
import fixture from './fixtures/tracks-contract-v1.json';

// Fresh deep copy per test so a mutation never leaks between cases.
const clone = (): any => JSON.parse(JSON.stringify(fixture));

function pathOf(raw: unknown): string {
  try {
    parseClipTracks(raw);
  } catch (e) {
    expect(e).toBeInstanceOf(TracksFormatError);
    return (e as TracksFormatError).path;
  }
  throw new Error('expected parseClipTracks to throw');
}

describe('parseClipTracks', () => {
  it('parses the shared v1 fixture', () => {
    const t = parseClipTracks(fixture);
    expect(t.body).toHaveLength(3);
    expect(t.objects.ball[1]).toBeNull();
    expect(t.objects.racket[0]).toBeNull();
    expect(t.video.frameCount).toBe(3);
    expect(t.body[1].detected).toBe(false);
    expect('image' in t.body[1]).toBe(false);
  });

  it('rejects an object track whose length is not frameCount', () => {
    const raw = clone();
    raw.objects.ball.pop();
    expect(pathOf(raw)).toBe('objects.ball');
  });

  it('rejects a box outside [0,1]', () => {
    const raw = clone();
    raw.objects.racket[1].box = [0.95, 0.4, 0.1, 0.2];
    expect(pathOf(raw)).toBe('objects.racket[1].box');
  });

  it('rejects formatVersion 2', () => {
    const raw = clone();
    raw.formatVersion = 2;
    expect(pathOf(raw)).toBe('formatVersion');
  });

  it('rejects non-contiguous body frameIdx', () => {
    const raw = clone();
    raw.body[2].frameIdx = 3;
    expect(pathOf(raw)).toBe('body[2].frameIdx');
  });

  it('rejects a body length that differs from frameCount', () => {
    const raw = clone();
    raw.body.pop();
    expect(pathOf(raw)).toBe('body');
  });

  it('rejects an undetected frame that carries landmarks', () => {
    const raw = clone();
    raw.body[1].image = raw.body[0].image;
    expect(pathOf(raw)).toBe('body[1].image');
  });

  it('rejects a detected frame with the wrong landmark count', () => {
    const raw = clone();
    raw.body[0].image.pop();
    expect(pathOf(raw)).toBe('body[0].image');
  });

  it('rejects confidence outside [0,1]', () => {
    const raw = clone();
    raw.objects.ball[0].confidence = 1.5;
    expect(pathOf(raw)).toBe('objects.ball[0].confidence');
  });

  it('rejects non-object input', () => {
    expect(pathOf(null)).toBe('');
    expect(pathOf('x')).toBe('');
  });

  it('rejects non-finite numbers', () => {
    const raw = clone();
    raw.video.fps = Number.NaN;
    expect(pathOf(raw)).toBe('video.fps');
  });
});
