import { describe, expect, it } from 'vitest';
import { extensionOf } from './attemptPaths';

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
