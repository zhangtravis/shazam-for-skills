import { describe, expect, it } from 'vitest';
import type { FrameLandmarks } from 'pipeline';
import { continuityReport, frameToSeconds, hipCenter, parseCropSpec, parseFrameRate, segmentDuration } from '../clipScreening';

/** A frame whose hips sit at (x, y); everything else is filler. Image
 * landmarks are [x, y, z, visibility], and only indices 23/24 are read. */
function frameAt(frameIdx: number, x: number, y: number, detected = true): FrameLandmarks {
  const image = Array.from({ length: 33 }, () => [0, 0, 0, 1]) as FrameLandmarks['image'];
  image![23] = [x, y, 0, 1];
  image![24] = [x, y, 0, 1];
  return { frameIdx, timestampMs: frameIdx * 33, detected, image };
}

describe('hipCenter', () => {
  it('averages the two hip landmarks', () => {
    const frame = frameAt(0, 0, 0);
    frame.image![23] = [0.4, 0.5, 0, 1];
    frame.image![24] = [0.6, 0.7, 0, 1];
    const [x, y] = hipCenter(frame)!;
    expect(x).toBeCloseTo(0.5, 10);
    expect(y).toBeCloseTo(0.6, 10);
  });

  it('returns null for an undetected frame rather than a bogus coordinate', () => {
    expect(hipCenter(frameAt(0, 0.5, 0.5, false))).toBeNull();
  });
});

describe('continuityReport', () => {
  it('reports a hard identity switch as a teleport', () => {
    // Steady at x=0.2, then one frame jumps to the far side of the frame.
    const frames = [...Array(10)].map((_, i) => frameAt(i, 0.2, 0.5));
    frames.push(frameAt(10, 0.8, 0.5));
    const report = continuityReport(frames);
    expect(report.teleports).toHaveLength(1);
    expect(report.teleports[0]!.frame).toBe(10);
    expect(report.teleports[0]!.dist).toBeCloseTo(0.6, 5);
  });

  it('MISSES a slow identity drift - the reason overlayFrames.ts exists', () => {
    // The measured failure: a switch spread over 20 frames at 0.036 of frame
    // width per step. Total travel is a whole body-width, and not one step
    // crosses the 0.05 threshold. This assertion pins the limitation as a
    // fact, so nobody "fixes" the threshold and believes the check is sound.
    const frames = [...Array(21)].map((_, i) => frameAt(i, 0.2 + i * 0.036, 0.5));
    const report = continuityReport(frames);
    expect(report.teleports).toEqual([]);
    expect(report.travelX).toBeCloseTo(0.72, 5);
  });

  it('measures how far the athlete travels, which decides if image-x metrics mean anything', () => {
    const stationary = continuityReport([...Array(30)].map((_, i) => frameAt(i, 0.5 + (i % 2) * 0.002, 0.5)));
    expect(stationary.travelX).toBeLessThan(0.01);

    const crossing = continuityReport([...Array(30)].map((_, i) => frameAt(i, 0.15 + i * 0.02, 0.5)));
    expect(crossing.travelX).toBeGreaterThan(0.5);
  });

  it('skips undetected frames instead of treating them as a jump to the origin', () => {
    const frames = [frameAt(0, 0.5, 0.5), frameAt(1, 0, 0, false), frameAt(2, 0.5, 0.5)];
    const report = continuityReport(frames);
    expect(report.teleports).toEqual([]);
    expect(report.medianStep).toBe(0);
  });

  it('offsets reported frame numbers when probing a slice of a longer clip', () => {
    const frames = [frameAt(0, 0.2, 0.5), frameAt(1, 0.9, 0.5)];
    expect(continuityReport(frames, { frameOffset: 1000 }).teleports[0]!.frame).toBe(1001);
  });

  it('has no steps to report for an empty or single-frame clip', () => {
    expect(continuityReport([]).medianStep).toBe(0);
    expect(continuityReport([]).xRange).toBeNull();
    expect(continuityReport([frameAt(0, 0.5, 0.5)]).teleports).toEqual([]);
  });
});

describe('parseCropSpec', () => {
  it('accepts ffmpeg W:H:X:Y', () => {
    expect(parseCropSpec('900:720:380:0')).toEqual({ width: 900, height: 720, x: 380, y: 0 });
  });

  it.each(['900:720:380', '900x720x380x0', '900:720:380:0:5', '-1:720:0:0', '900.5:720:0:0', ''])(
    'rejects %s rather than letting ffmpeg fail mid-encode',
    (spec) => expect(() => parseCropSpec(spec)).toThrow(/--crop must be W:H:X:Y/),
  );

  it('rejects a zero-area crop', () => {
    expect(() => parseCropSpec('0:720:0:0')).toThrow(/non-zero/);
  });
});

describe('segmentDuration', () => {
  it('returns the span with no warning for a normal repetition', () => {
    expect(segmentDuration(11.3, 14.9)).toEqual({ seconds: 3.5999999999999996, warning: null });
  });

  it('warns, but does not throw, on a range long enough to hold two repetitions', () => {
    const { seconds, warning } = segmentDuration(0, 40);
    expect(seconds).toBe(40);
    expect(warning).toMatch(/long for one repetition/);
  });

  it('throws when the range is inverted or empty', () => {
    expect(() => segmentDuration(14.9, 11.3)).toThrow(/must be after/);
    expect(() => segmentDuration(5, 5)).toThrow(/must be after/);
  });

  it('throws on a non-numeric bound rather than producing NaN seconds', () => {
    expect(() => segmentDuration(Number('abc'), 10)).toThrow(/must be numbers/);
  });
});

describe('frameToSeconds', () => {
  it('converts using the real frame rate', () => {
    expect(frameToSeconds(1350, 29.97)).toBeCloseTo(45.045, 3);
    expect(frameToSeconds(850, 59.94)).toBeCloseTo(14.181, 3);
  });

  it('refuses a non-positive fps instead of dividing by zero', () => {
    expect(() => frameToSeconds(10, 0)).toThrow(/fps must be positive/);
  });

  it('refuses a fractional frame index', () => {
    expect(() => frameToSeconds(10.5, 30)).toThrow(/non-negative integer/);
  });
});

describe('parseFrameRate', () => {
  it('parses ffprobe rationals', () => {
    expect(parseFrameRate('30000/1001')).toBeCloseTo(29.97, 2);
    expect(parseFrameRate('60/1')).toBe(60);
    expect(parseFrameRate('30')).toBe(30);
  });

  it('throws on unparseable input rather than silently returning NaN', () => {
    expect(() => parseFrameRate('0/0')).toThrow(/unparseable/);
    expect(() => parseFrameRate('N/A')).toThrow(/unparseable/);
  });
});

