import { describe, expect, it } from 'vitest';
import { calloutCaption } from './calloutCaption';

describe('calloutCaption', () => {
  it('names the circled joint and the side it was resolved to', () => {
    expect(calloutCaption('hip', 'right')).toBe('Circled: your right hip');
  });

  it('returns null when no joint was flagged, so nothing is captioned', () => {
    expect(calloutCaption(null, 'right')).toBeNull();
  });

  it('omits the side when the clip has none rather than guessing one', () => {
    expect(calloutCaption('hip', null)).toBe('Circled: your hip');
  });
});
