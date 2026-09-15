import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { analyzeReferenceClip } from '../src/analyzeReferenceClip';
import { computePhaseMetrics } from '../src/metrics';
import { deriveRenderableClip } from '../src/renderable';
import { BASKETBALL_LATERALITY_CONFIG } from './fixtures';
import type { FrameLandmarks } from '../src/types';
import realRight from './fixtures/real-clip-free-throw-right.json';
import realBack from './fixtures/real-clip-free-throw-back.json';

function loadSkillForTest(id: string) {
  // pipeline/ must stay pure, so the package itself never reads disk - but a
  // TEST may, and reading the real skill file is the point: a hand-written
  // copy here could drift from content/skills/ without anything noticing.
  return JSON.parse(readFileSync(new URL(`../../content/skills/${id}.json`, import.meta.url), 'utf8'));
}

describe('analyzeReferenceClip - regression anchor on real captured data', () => {
  it('reproduces the validated fps/side/phases for free-throw-right', () => {
    const analysis = analyzeReferenceClip(realRight as unknown as FrameLandmarks[], BASKETBALL_LATERALITY_CONFIG);
    expect(analysis.fps).toBeCloseTo(24, 0);
    expect(analysis.side).toBe('right');
    expect(analysis.phases).toEqual({ setup: 78, dip: 93, release: 115, followThrough: 122 });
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

  it('routes a passed skill through to phases and metrics, rather than ignoring it', () => {
    const skill = loadSkillForTest('basketball-free-throw');
    const withSkill = analyzeReferenceClip(realRight as unknown as FrameLandmarks[], BASKETBALL_LATERALITY_CONFIG, skill);
    const withoutSkill = analyzeReferenceClip(realRight as unknown as FrameLandmarks[], BASKETBALL_LATERALITY_CONFIG);
    // The skill file and the built-in defaults agree on release and
    // followThrough, and differ on setup/dip (the skill uses shot.ts, the
    // defaults keep the old chain for the protected tests). So release-phase
    // metrics must match, and setup/dip must not - which also proves the
    // skill is read rather than dropped.
    for (const name of ['elbowFlare', 'releaseElbowExtension', 'followThroughHold']) {
      expect(withSkill.metrics[name]).toEqual(withoutSkill.metrics[name]);
    }
    expect(withSkill.phases.release).toBe(withoutSkill.phases.release);
    expect(withSkill.phases.dip).not.toBe(withoutSkill.phases.dip);

    const oneMetricOnly = { ...skill, metrics: skill.metrics.slice(0, 1) };
    const trimmed = analyzeReferenceClip(realRight as unknown as FrameLandmarks[], BASKETBALL_LATERALITY_CONFIG, oneMetricOnly);
    expect(Object.keys(trimmed.metrics)).toEqual([skill.metrics[0].name]);
  });
});
