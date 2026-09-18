import { describe, expect, it } from 'vitest';
import { bandSide, bandTrack } from './bandTrack';

const diff = (userValue: number, referenceRange: [number, number] = [100, 150], referenceMean = 125) =>
  ({ phase: 'contact', userValue, referenceMean, referenceRange, deltaFromMean: userValue - referenceMean, inBand: userValue >= referenceRange[0] && userValue <= referenceRange[1] });

describe('bandTrack', () => {
  it('puts an in-band value between the band edges, with room either side', () => {
    const track = bandTrack(diff(125))!;
    expect(track.bandStart).toBeGreaterThan(0);
    expect(track.bandEnd).toBeLessThan(1);
    expect(track.value).toBeCloseTo(0.5);
    expect(track.mean).toBeCloseTo(0.5);
  });

  it('draws a value past the top edge to the right of the band, still on the track', () => {
    const track = bandTrack(diff(170))!;
    expect(track.value).toBeGreaterThan(track.bandEnd);
    expect(track.value).toBeLessThan(1);
  });

  it('shows a 1-degree miss as barely past the edge, not far out', () => {
    const track = bandTrack(diff(151))!;
    expect(track.value - track.bandEnd).toBeLessThan(0.03);
  });

  it('draws a value below the band to its left', () => {
    const track = bandTrack(diff(60))!;
    expect(track.value).toBeLessThan(track.bandStart);
    expect(track.value).toBeGreaterThan(0);
  });

  it('still has a scale on a zero-width (single-clip) band', () => {
    const track = bandTrack(diff(40, [35, 35], 35))!;
    expect(track.bandStart).toBe(track.bandEnd);
    expect(track.value).toBeGreaterThan(track.bandEnd);
    expect(bandTrack(diff(35, [35, 35], 35))).not.toBeNull();
    expect(bandTrack(diff(0, [0, 0], 0))).not.toBeNull();
  });

  it('returns null for a malformed diff rather than drawing garbage', () => {
    expect(bandTrack(diff(NaN))).toBeNull();
    expect(bandTrack(diff(10, [20, 5]))).toBeNull();
  });
});

describe('bandSide', () => {
  it('reads the side off the edges', () => {
    expect(bandSide(diff(152))).toBe('above');
    expect(bandSide(diff(90))).toBe('below');
    expect(bandSide(diff(125))).toBeNull();
  });
});
