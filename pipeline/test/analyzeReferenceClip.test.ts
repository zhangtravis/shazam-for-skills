import { describe, expect, it } from 'vitest';
import { analyzeReferenceClip } from '../src/analyzeReferenceClip';
import { computePhaseMetrics } from '../src/metrics';
import { deriveRenderableClip } from '../src/renderable';
import type { FrameLandmarks } from '../src/types';
import realRight from './fixtures/real-clip-free-throw-right.json';
import realBack from './fixtures/real-clip-free-throw-back.json';

describe('analyzeReferenceClip - regression anchor on real captured data', () => {
  it('reproduces the validated fps/side/phases for free-throw-right', () => {
    const analysis = analyzeReferenceClip(realRight as unknown as FrameLandmarks[]);
    expect(analysis.fps).toBeCloseTo(24, 0);
    expect(analysis.side).toBe('right');
    expect(analysis.phases).toEqual({ setup: 79, dip: 95, release: 116, followThrough: 123 });
  });

  it('reproduces the validated phases for free-throw-back', () => {
    const analysis = analyzeReferenceClip(realBack as unknown as FrameLandmarks[]);
    expect(analysis.fps).toBeCloseTo(24, 0);
    expect(analysis.phases).toEqual({ setup: 78, dip: 78, release: 101, followThrough: 108 });
  });

  it('computes all six contract metrics with finite, plausible values', () => {
    const analysis = analyzeReferenceClip(realRight as unknown as FrameLandmarks[]);
    for (const [name, metric] of Object.entries(analysis.metrics)) {
      expect(Number.isFinite(metric.value), `${name} should be finite`).toBe(true);
    }
    // Sanity bounds a genuine regression (e.g. a sign-convention bug, a
    // wrong landmark index) would very likely violate - not tight enough to
    // be a false-positive risk from ordinary clip-to-clip variation.
    expect(analysis.metrics.elbowAngle.value).toBeGreaterThan(0);
    expect(analysis.metrics.elbowAngle.value).toBeLessThanOrEqual(180);
    expect(analysis.metrics.kneeBend.value).toBeGreaterThan(0);
    expect(analysis.metrics.kneeBend.value).toBeLessThanOrEqual(180);
    expect(analysis.metrics.elbowFlare.value).toBeGreaterThanOrEqual(0);
    expect(analysis.metrics.elbowFlare.value).toBeLessThanOrEqual(180);
    expect(analysis.metrics.stanceWidthRatio.value).toBeGreaterThan(0);
    expect(analysis.metrics.followThroughHold.value).toBeGreaterThanOrEqual(0);
  });

  it('matches metrics computed directly via deriveRenderableClip + computePhaseMetrics - the orchestrator must not reimplement or drift from the shared stages', () => {
    const frames = realBack as unknown as FrameLandmarks[];
    const analysis = analyzeReferenceClip(frames);
    const { features, phases, fps } = deriveRenderableClip(frames);
    const directMetrics = computePhaseMetrics(features, phases, fps);
    expect(analysis.metrics).toEqual(directMetrics);
  });

  it('is deterministic - the same clip analyzed twice produces identical results, including orientation/yaw', () => {
    const frames = realRight as unknown as FrameLandmarks[];
    expect(analyzeReferenceClip(frames)).toEqual(analyzeReferenceClip(frames));
  });

  it('reports a finite canonical yaw within (-180, 180]', () => {
    const analysis = analyzeReferenceClip(realRight as unknown as FrameLandmarks[]);
    expect(Number.isFinite(analysis.canonicalYawDegrees)).toBe(true);
    expect(analysis.canonicalYawDegrees).toBeGreaterThan(-180);
    expect(analysis.canonicalYawDegrees).toBeLessThanOrEqual(180);
  });
});
