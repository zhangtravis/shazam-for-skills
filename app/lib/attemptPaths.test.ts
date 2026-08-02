import { describe, expect, it } from 'vitest';
import { extensionOf, mimeTypeFor } from './attemptPaths';

describe('extensionOf', () => {
  it('reads the extension expo-camera actually produces on iOS', () => {
    expect(extensionOf('file:///var/mobile/tmp/abc123.MOV')).toBe('mov');
  });

  it('lowercases the extension', () => {
    expect(extensionOf('file:///tmp/clip.MP4')).toBe('mp4');
  });

  it('strips a query/fragment before finding the extension', () => {
    expect(extensionOf('ph://12345/L0/001?ext=MOV')).toBe('mov');
  });

  it('falls back to mov when there is no extension at all', () => {
    expect(extensionOf('ph://12345-6789-ABCD')).toBe('mov');
  });

  it('falls back to mov for a trailing dot with nothing after it', () => {
    expect(extensionOf('file:///tmp/clip.')).toBe('mov');
  });
});

describe('mimeTypeFor', () => {
  it('maps mov to video/quicktime', () => {
    expect(mimeTypeFor('mov')).toBe('video/quicktime');
  });

  it('maps mp4 to video/mp4', () => {
    expect(mimeTypeFor('mp4')).toBe('video/mp4');
  });

  it('is case-insensitive', () => {
    expect(mimeTypeFor('MOV')).toBe('video/quicktime');
  });

  it('falls back to video/quicktime for an unknown extension', () => {
    expect(mimeTypeFor('webm')).toBe('video/quicktime');
  });
});
