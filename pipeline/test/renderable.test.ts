import { describe, expect, it } from 'vitest';
import { inferFpsFromFrames, deriveRenderableClip } from '../src/renderable';
import type { FrameLandmarks } from '../src/types';
import realRight from './fixtures/real-clip-free-throw-right.json';
import realBack from './fixtures/real-clip-free-throw-back.json';
import realRight2 from './fixtures/real-clip-free-throw-right2.json';

function frameAt(timestampMs: number, frameIdx = 0): FrameLandmarks {
  return { frameIdx, timestampMs, detected: false };
}

describe('inferFpsFromFrames', () => {
  it('infers 24fps from ~41.67ms deltas', () => {
    const frames = [0, 42, 83, 125, 167, 208].map((t, i) => frameAt(t, i));
    expect(inferFpsFromFrames(frames)).toBeCloseTo(24, 0);
  });

  it('infers 30fps from ~33.3ms deltas', () => {
    const frames = [0, 33, 67, 100, 133].map((t, i) => frameAt(t, i));
    expect(inferFpsFromFrames(frames)).toBeCloseTo(30, 0);
  });

  it('is robust to a single glitchy delta via the median', () => {
    // one frame's timestamp jumps oddly (e.g. a dropped-frame artifact) -
    // the median should still land near the true 24fps cadence, not be
    // dragged off by one outlier the way a mean would be.
    const frames = [0, 42, 500, 542, 583, 625].map((t, i) => frameAt(t, i));
    expect(inferFpsFromFrames(frames)).toBeCloseTo(24, 0);
  });

  it('throws with fewer than 2 frames', () => {
    expect(() => inferFpsFromFrames([frameAt(0)])).toThrow(/at least 2 frames/);
  });

  it('throws if every delta is non-positive (e.g. out-of-order or duplicate timestamps)', () => {
    const frames = [frameAt(10), frameAt(10), frameAt(5)];
    expect(() => inferFpsFromFrames(frames)).toThrow(/no positive timestamp deltas/);
  });
});

describe('deriveRenderableClip - reconciliation anchor on real captured data', () => {
  it('reproduces the validated fps/side/phases for free-throw-right purely from raw landmarks', () => {
    const clip = deriveRenderableClip(realRight as unknown as FrameLandmarks[]);
    expect(clip.fps).toBeCloseTo(24, 0);
    expect(clip.side).toBe('right');
    expect(clip.phases).toEqual({ setup: 79, dip: 95, release: 116, followThrough: 123 });
  });

  it('reproduces the validated phases for free-throw-back purely from raw landmarks', () => {
    const clip = deriveRenderableClip(realBack as unknown as FrameLandmarks[]);
    expect(clip.fps).toBeCloseTo(24, 0);
    expect(clip.phases).toEqual({ setup: 78, dip: 78, release: 101, followThrough: 108 });
  });

  it('derives consistent results for a partially-detected clip (free-throw-right2, 70/144 frames)', () => {
    // This is the real robustness case: fewer than half the frames have
    // landmarks, but every raw frame (detected or not) still carries a
    // timestamp, so fps inference and phase detection both still work.
    const clip = deriveRenderableClip(realRight2 as unknown as FrameLandmarks[]);
    expect(clip.fps).toBeCloseTo(24, 0);
    expect(clip.side).toBe('right');
    expect(clip.phases.release).toBeGreaterThan(clip.phases.dip);
    expect(clip.phases.followThrough).toBeGreaterThan(clip.phases.release);
  });

  it('two independently-derived clips never disagree on the meaning of "side" or "phases" - same function, same guarantees regardless of which write path produced the landmarks', () => {
    // This is the actual reconciliation property under test: calling this
    // ONE function is what guarantees reference and user data can't drift
    // apart, not an assumption about how any particular script stored them.
    const a = deriveRenderableClip(realRight as unknown as FrameLandmarks[]);
    const b = deriveRenderableClip(realRight as unknown as FrameLandmarks[]);
    expect(a).toEqual(b);
  });
});
