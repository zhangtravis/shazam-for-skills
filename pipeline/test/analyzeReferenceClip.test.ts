import { describe, expect, it } from 'vitest';
import { analyzeReferenceClip } from '../src/analyzeReferenceClip';
import { computePhaseMetrics } from '../src/metrics';
import { deriveRenderableClip } from '../src/renderable';
import { BASKETBALL_LATERALITY_CONFIG } from './fixtures';
import type { FrameLandmarks } from '../src/types';
import realRight from './fixtures/real-clip-free-throw-right.json';
import realBack from './fixtures/real-clip-free-throw-back.json';

describe('analyzeReferenceClip - regression anchor on real captured data', () => {
  it('reproduces the validated fps/side/phases for free-throw-right', () => {
    const analysis = analyzeReferenceClip(realRight as unknown as FrameLandmarks[], BASKETBALL_LATERALITY_CONFIG);
    expect(analysis.fps).toBeCloseTo(24, 0);
    expect(analysis.side).toBe('right');
    expect(analysis.phases).toEqual({ setup: 75, dip: 94, release: 116, followThrough: 123 });
  });

  it('reproduces the validated release/follow-through for free-throw-back, and keeps valid phase ordering throughout', () => {
    // free-throw-back's release is visually a near-symmetric two-handed
    // finish (both arms extend together) - a genuinely hard case for ANY
    // laterality signal, kinematic or visibility-based, consistent with
    // docs/PIPELINE.md §4's own warning about back views. Its resolved side
    // is intentionally not asserted here; setup/dip depend on which leg's
    // kneeAngle feeds the backward walk, which does shift with side. release
    // and followThrough don't, because the global wristY extremum lands on
    // (near enough) the same frame for both wrists in this specific clip.
    const analysis = analyzeReferenceClip(realBack as unknown as FrameLandmarks[], BASKETBALL_LATERALITY_CONFIG);
    expect(analysis.fps).toBeCloseTo(24, 0);
    expect(analysis.phases.release).toBe(101);
    expect(analysis.phases.followThrough).toBe(108);
    expect(analysis.phases.setup).toBeLessThanOrEqual(analysis.phases.dip);
    expect(analysis.phases.dip).toBeLessThan(analysis.phases.release);
    expect(analysis.phases.release).toBeLessThan(analysis.phases.followThrough);
  });

  it('computes all six contract metrics with finite, plausible values', () => {
    const analysis = analyzeReferenceClip(realRight as unknown as FrameLandmarks[], BASKETBALL_LATERALITY_CONFIG);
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
    const analysis = analyzeReferenceClip(frames, BASKETBALL_LATERALITY_CONFIG);
    const { features, phases, fps } = deriveRenderableClip(frames, BASKETBALL_LATERALITY_CONFIG);
    const directMetrics = computePhaseMetrics(features, phases, fps);
    expect(analysis.metrics).toEqual(directMetrics);
  });

  it('is deterministic - the same clip analyzed twice produces identical results, including canonical yaw', () => {
    const frames = realRight as unknown as FrameLandmarks[];
    expect(analyzeReferenceClip(frames, BASKETBALL_LATERALITY_CONFIG)).toEqual(analyzeReferenceClip(frames, BASKETBALL_LATERALITY_CONFIG));
  });

  it('reports a finite canonical yaw within (-180, 180]', () => {
    const analysis = analyzeReferenceClip(realRight as unknown as FrameLandmarks[], BASKETBALL_LATERALITY_CONFIG);
    expect(Number.isFinite(analysis.canonicalYawDegrees)).toBe(true);
    expect(analysis.canonicalYawDegrees).toBeGreaterThan(-180);
    expect(analysis.canonicalYawDegrees).toBeLessThanOrEqual(180);
  });
});
