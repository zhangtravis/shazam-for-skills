import { describe, expect, it } from 'vitest';
import { detectPhases } from '../src/keyEvents';
import { resolveLaterality } from '../src/laterality';
import { extractFeatureSeries } from '../src/features';
import { computePhaseMetrics } from '../src/metrics';
import { BASKETBALL_LATERALITY_CONFIG } from './fixtures';
import type { FrameFeatures, FrameLandmarks } from '../src/types';
import realClip from './fixtures/real-clip-free-throw-right.json';
import realClipRight2 from './fixtures/real-clip-free-throw-right2.json';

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
    // the real, shallower pre-release dip (peaking at frame 22) that precedes
    // the rise into release. The real dip is a multi-frame BUMP rather than a
    // one-frame spike, because a one-frame spike is exactly what a moving
    // average is supposed to erase - pinning an index on one would be
    // measuring the smoothing width, not the property under test. Kept well
    // separated from the bounce so the expectation doesn't depend on how the
    // average blends nearby events, only on the property this test exists to
    // lock in: the nearest turnaround to release wins, not the global max.
    const wristY = [
      0.50, 0.50, 0.90, 0.50, 0.50, 0.50, 0.50, 0.50, 0.50, 0.50,
      0.50, 0.50, 0.50, 0.50, 0.50, 0.50, 0.50, 0.50, 0.50, 0.52,
      0.56, 0.60, 0.61, 0.60, 0.56, 0.50, 0.42, 0.33, 0.24, 0.16,
      0.10, 0.06, 0.15, 0.28,
    ];
    const knee = new Array(wristY.length).fill(170);
    const phases = detectPhases(series(wristY, knee), FPS);
    expect(phases.release).toBe(31);
    expect(phases.dip).toBe(21); // on the real bump, not pinned exactly - see comment above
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

    // Values re-pinned against a fresh `extract_poses.py` run - the
    // checked-in fixture predated the current extractor and had drifted
    // (see ADR 0015's laterality follow-up). Free-throw-right's release
    // clearly shows full arm extension in the rendered frame. If this test
    // starts failing, either a real behavior change happened (update the
    // expectation deliberately) or an accuracy regression crept in
    // (investigate before touching this number).
    expect(side).toBe('right');
    expect(phases).toEqual({ setup: 78, dip: 93, release: 115, followThrough: 122 });

    const metrics = computePhaseMetrics(features, phases, FPS);
    expect(metrics.elbowAngle.value).toBeCloseTo(96.0, 0);
    expect(metrics.kneeBend.value).toBeCloseTo(154.0, 0);
  });

  it('does not stall the setup walk on plateau jitter (regression #41: free-throw-right2)', () => {
    // This clip's shooter holds a near-constant stance for ~20 frames before
    // dipping, so its kneeAngle is a flat, noisy plateau (~165-172 deg) rather
    // than a clean ramp. With a 5-frame smoothing window a 1.0 deg jitter at
    // frame 25 survived as a "local max", the backward walk committed to it on
    // its very first comparison, and setup collapsed onto dip - reading
    // elbowAngle at 158.6 deg (an almost straight, hanging arm) instead of a
    // real shot-pocket value. See docs/PIPELINE.md 6.2.
    const frames = realClipRight2 as unknown as FrameLandmarks[];
    const { side } = resolveLaterality(frames, BASKETBALL_LATERALITY_CONFIG);
    const features = extractFeatureSeries(frames, side);
    const phases = detectPhases(features, FPS);

    expect(side).toBe('right');
    expect(phases).toEqual({ setup: 15, dip: 24, release: 53, followThrough: 60 });
    // The structural invariant the old behaviour violated. Note setup === dip
    // is legitimate in general (docs/PIPELINE.md 6.4) - it is wrong *here*,
    // where the clip plainly contains a distinct straight-legged stance.
    expect(phases.setup).not.toBe(phases.dip);

    // The metric the misdetection actually corrupted. The two other side-view
    // fixtures read 96 and ~99.7; a straight-arm reading near 158 is the
    // regression this locks out, so the bound is deliberately loose.
    const metrics = computePhaseMetrics(features, phases, FPS);
    expect(metrics.elbowAngle.value).toBeCloseTo(118.8, 0);
    expect(metrics.elbowAngle.value).toBeLessThan(130);
  });
});
