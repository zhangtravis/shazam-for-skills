import { describe, expect, it } from 'vitest';
import { detectPhases } from '../src/keyEvents';
import { resolveLaterality } from '../src/laterality';
import { extractFeatureSeries } from '../src/features';
import { computePhaseMetrics } from '../src/metrics';
import { BASKETBALL_LATERALITY_CONFIG } from './fixtures';
import type { FrameFeatures, FrameLandmarks } from '../src/types';
import realClip from './fixtures/real-clip-free-throw-right.json';

const FPS = 24;

/** Builds a synthetic FrameFeatures series from just wristY/knee curves -
 * detectPhases only reads these two fields, so this is enough to exercise
 * the real phase-detection logic without synthesizing full landmarks. */
function series(wristY: number[], knee: number[]): (FrameFeatures | null)[] {
  return wristY.map((y, i) => ({
    frameIdx: i,
    timestampMs: (i / FPS) * 1000,
    wristYImage: y,
    kneeAngle: knee[i],
    elbowAngle: 100,
    elbowFlare: 10,
    stanceWidthRatio: 1,
    armVisibility: 1,
    legVisibility: 1,
    stanceVisibility: 1,
  }));
}

describe('detectPhases - synthetic motion shapes', () => {
  it('finds setup/dip/release/followThrough in a clean single shot with no pre-motion', () => {
    // wristY: high (low number) at start standing, dips down (bigger number),
    // then rises sharply to the true release (smallest number = highest point)
    const wristY = [0.5, 0.5, 0.5, 0.55, 0.6, 0.6, 0.5, 0.4, 0.3, 0.2, 0.19, 0.25, 0.3];
    const knee = [170, 170, 170, 165, 150, 148, 150, 160, 168, 172, 172, 170, 168];
    const phases = detectPhases(series(wristY, knee), FPS);
    expect(phases.release).toBe(10); // global min of wristY
    expect(phases.dip).toBeLessThan(phases.release);
    expect(phases.setup).toBeLessThanOrEqual(phases.dip);
    expect(phases.followThrough).toBeGreaterThan(phases.release);
  });

  it('does NOT let an earlier, deeper dribble bounce steal the dip frame (regression: docs/PIPELINE.md §6.1)', () => {
    // A deep dribble bounce (frame 2, very high wristY) happens well before
    // the real, shallower pre-release dip (frame 20) that immediately
    // precedes the rise into release (frame 24). Kept well-separated
    // (beyond the 5-frame smoothing window) so the expected result doesn't
    // depend on exactly how the moving average blends nearby events - only
    // on the qualitative property this test exists to lock in: the nearest
    // turnaround to release wins, not the global-max dribble bounce.
    const wristY = [
      0.5, 0.5, 0.9, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5,
      0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5,
      0.6, 0.5, 0.4, 0.3, 0.15, 0.25,
    ];
    const knee = new Array(wristY.length).fill(170);
    const phases = detectPhases(series(wristY, knee), FPS);
    expect(phases.release).toBe(24);
    expect(phases.dip).toBe(18); // near frame 20's turnaround, not pinned exactly - see comment above
    expect(phases.dip).not.toBe(2);
  });

  it('allows setup === dip when there is no distinct static hold (docs/PIPELINE.md §6.4)', () => {
    // Knee angle never plateaus before the dip - continuous motion into
    // the shot, e.g. a dribble-straight-into-jumpshot player.
    const wristY = [0.6, 0.55, 0.5, 0.45, 0.4, 0.3, 0.2, 0.15, 0.25];
    const knee = [140, 145, 150, 155, 160, 163, 166, 168, 165]; // monotonic increase, no local max before dip
    const phases = detectPhases(series(wristY, knee), FPS);
    expect(phases.setup).toBe(phases.dip);
  });

  it('always orders phases setup <= dip < release < followThrough', () => {
    const wristY = [0.5, 0.52, 0.6, 0.65, 0.55, 0.4, 0.25, 0.18, 0.3, 0.35];
    const knee = [172, 171, 168, 150, 152, 158, 165, 170, 172, 171];
    const phases = detectPhases(series(wristY, knee), FPS);
    expect(phases.setup).toBeLessThanOrEqual(phases.dip);
    expect(phases.dip).toBeLessThan(phases.release);
    expect(phases.release).toBeLessThan(phases.followThrough);
  });

  it('caps followThrough at the last available frame instead of running past it', () => {
    // release on the very last frame - +0.3s*24fps would run off the end
    const wristY = [0.5, 0.5, 0.5, 0.3, 0.1];
    const knee = new Array(wristY.length).fill(170);
    const phases = detectPhases(series(wristY, knee), FPS);
    expect(phases.release).toBe(4);
    expect(phases.followThrough).toBe(4);
  });

  it('throws a clear error rather than returning garbage when nothing was detected', () => {
    const noDetections: (FrameFeatures | null)[] = new Array(10).fill(null);
    expect(() => detectPhases(noDetections, FPS)).toThrow(/no detected frames/);
  });
});

describe('full chain on real captured data (regression anchor)', () => {
  it('reproduces the validated phases for free-throw-right.mp4', () => {
    const frames = realClip as unknown as FrameLandmarks[];
    const { side } = resolveLaterality(frames, BASKETBALL_LATERALITY_CONFIG);
    const features = extractFeatureSeries(frames, side);
    const phases = detectPhases(features, FPS);

    // These exact values were captured from a real, visually-verified
    // extraction run (see HANDOFF.md / docs/PIPELINE.md) - free-throw-right's
    // release clearly shows full arm extension in the rendered frame. If
    // this test starts failing, either a real behavior change happened
    // (update the expectation deliberately) or an accuracy regression
    // crept in (investigate before touching this number).
    expect(side).toBe('right');
    expect(phases).toEqual({ setup: 79, dip: 95, release: 116, followThrough: 123 });

    const metrics = computePhaseMetrics(features, phases, FPS);
    expect(metrics.elbowAngle.value).toBeCloseTo(97.6, 0);
    expect(metrics.kneeBend.value).toBeCloseTo(148.0, 0);
  });
});
