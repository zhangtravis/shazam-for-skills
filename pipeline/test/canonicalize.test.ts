import { describe, expect, it } from 'vitest';
import { canonicalizeFrames } from '../src/canonicalize';
import { computeCameraOrientation } from '../src/cameraAngle';
import { elbowAngle, kneeAngle, stanceWidthRatio, elbowFlare } from '../src/angles';
import { extractFeatureSeries } from '../src/features';
import { detectPhases } from '../src/keyEvents';
import { computePhaseMetrics } from '../src/metrics';
import { makeWorldLandmarks, makeImageLandmarks, BASKETBALL_LATERALITY_CONFIG } from './fixtures';
import { deriveRenderableClip } from '../src/renderable';
import { analyzeReferenceClip } from '../src/analyzeReferenceClip';
import * as L from '../src/landmarks';
import type { FrameLandmarks } from '../src/types';
import realRight from './fixtures/real-clip-free-throw-right.json';
import realBack from './fixtures/real-clip-free-throw-back.json';

function sideViewFrame(): FrameLandmarks {
  // Shoulders separated in depth only (a pure side view, z-heavy) - the
  // synthetic case whose rotation-to-canonical-frame result is easiest to
  // hand-verify.
  return {
    frameIdx: 0,
    timestampMs: 0,
    detected: true,
    image: makeImageLandmarks(),
    world: makeWorldLandmarks({
      [L.LEFT_SHOULDER]: [0, 0, -0.2],
      [L.RIGHT_SHOULDER]: [0, 0, 0.2],
      [L.RIGHT_ELBOW]: [0, -0.3, 0.2],
      [L.RIGHT_WRIST]: [0, -0.6, 0.2],
    }),
  };
}

describe('canonicalizeFrames - synthetic geometry', () => {
  it('rotates a side-view clip so the shoulder line lands on +x with no z component', () => {
    const { frames } = canonicalizeFrames([sideViewFrame()]);
    const [x, z] = computeCameraOrientation(frames);
    expect(x).toBeCloseTo(1, 5);
    expect(z).toBeCloseTo(0, 5);
  });

  it('leaves an already-canonical (frontal-view) clip unchanged in x-z', () => {
    const frontal: FrameLandmarks = {
      frameIdx: 0,
      timestampMs: 0,
      detected: true,
      world: makeWorldLandmarks({ [L.LEFT_SHOULDER]: [-0.2, 0, 0], [L.RIGHT_SHOULDER]: [0.2, 0, 0] }),
    };
    const { frames, yawDegrees } = canonicalizeFrames([frontal]);
    expect(yawDegrees).toBeCloseTo(0, 5);
    expect(frames[0].world![L.LEFT_SHOULDER]).toEqual(frontal.world![L.LEFT_SHOULDER]);
  });

  it('never touches y or image-space landmarks', () => {
    const frame = sideViewFrame();
    const { frames } = canonicalizeFrames([frame]);
    expect(frames[0].world![L.RIGHT_WRIST][1]).toBe(frame.world![L.RIGHT_WRIST][1]);
    expect(frames[0].image).toBe(frame.image);
  });

  it('passes an undetected frame through unchanged', () => {
    const undetected: FrameLandmarks = { frameIdx: 0, timestampMs: 0, detected: false };
    const { frames } = canonicalizeFrames([sideViewFrame(), undetected]);
    expect(frames[1]).toEqual(undetected);
  });

  it('is idempotent-ish: re-canonicalizing an already-canonical clip is a near-no-op (yaw ~0)', () => {
    const once = canonicalizeFrames([sideViewFrame()]);
    const twice = canonicalizeFrames(once.frames);
    expect(twice.yawDegrees).toBeCloseTo(0, 5);
  });

  it('does not throw on degenerate input (empty clip, or nobody detected) - it must run unconditionally before the validity gate, which is what actually rejects this input', () => {
    expect(canonicalizeFrames([])).toEqual({ frames: [], yawDegrees: 0 });
    const undetected: FrameLandmarks = { frameIdx: 0, timestampMs: 0, detected: false };
    expect(canonicalizeFrames([undetected])).toEqual({ frames: [undetected], yawDegrees: 0 });
  });
});

describe('canonicalization vs. single-joint / fixed-axis metrics on real captured data', () => {
  // These assertions are the actual empirical check behind
  // docs/decisions/0005-canonicalization.md's own math: a single-joint angle
  // (elbow, knee) is rotation-invariant by construction (it only depends on
  // vectors emanating from one point), and elbowFlare/stanceWidthRatio, AS
  // CURRENTLY FORMULATED, are also invariant under a rotation about the y
  // axis specifically - elbowFlare measures the angle against a FIXED
  // vertical reference (which a y-axis rotation maps to itself), and
  // stanceWidthRatio is a pure ratio of two Euclidean distances (which any
  // rotation preserves). Canonicalization is real, principled work - it
  // establishes a body-relative frame future metrics and renderers can rely
  // on, and there is no cheaper way to get it - but for the six metrics AS
  // THEY EXIST TODAY, it is measurably a NO-OP. Do not oversell it as
  // changing today's numbers; the value is in what it enables, not in a
  // score change on this fixture pair. See docs/PIPELINE.md's
  // canonicalization section.
  it('elbowAngle, kneeAngle, elbowFlare, stanceWidthRatio are numerically identical before and after canonicalization', () => {
    for (const fixture of [realRight, realBack]) {
      const frames = fixture as unknown as FrameLandmarks[];
      const { frames: canonical } = canonicalizeFrames(frames);
      const detectedIdx = frames.findIndex((f) => f.detected && f.world);
      expect(detectedIdx).toBeGreaterThanOrEqual(0);
      const raw = frames[detectedIdx].world!;
      const rotated = canonical[detectedIdx].world!;
      for (const side of ['left', 'right'] as const) {
        expect(elbowAngle(rotated, side)).toBeCloseTo(elbowAngle(raw, side), 9);
        expect(kneeAngle(rotated, side)).toBeCloseTo(kneeAngle(raw, side), 9);
        expect(elbowFlare(rotated, side)).toBeCloseTo(elbowFlare(raw, side), 9);
      }
      expect(stanceWidthRatio(rotated)).toBeCloseTo(stanceWidthRatio(raw), 9);
    }
  });

  it('does not change deriveRenderableClip\'s phase indices for a confidently-single-sided clip - phase detection depends only on image-space wristY and knee angle, both rotation-invariant', () => {
    // free-throw-right: visually confirmed one clearly-tracked shooting arm
    // (see docs/PIPELINE.md's laterality section) - side and phases are both
    // unchanged from before canonicalization/laterality existed.
    const right = deriveRenderableClip(realRight as unknown as FrameLandmarks[], BASKETBALL_LATERALITY_CONFIG);
    expect(right.side).toBe('right');
    expect(right.phases).toEqual({ setup: 78, dip: 93, release: 115, followThrough: 122 });
  });

  it('reports the same six contract metrics through analyzeReferenceClip as computed directly pre-canonicalization, confirming the wiring is a measured no-op end to end, not just at the angle-formula level', () => {
    for (const fixture of [realRight, realBack]) {
      const frames = fixture as unknown as FrameLandmarks[];
      const canonicalAnalysis = analyzeReferenceClip(frames, BASKETBALL_LATERALITY_CONFIG);
      // Reproduce the pre-canonicalization pipeline directly, on the RAW
      // (non-rotated) frames, using the same side analyzeReferenceClip
      // resolved - isolates canonicalization's own effect from laterality's.
      const side = canonicalAnalysis.side;
      const features = extractFeatureSeries(frames, side);
      const phases = detectPhases(features, canonicalAnalysis.fps);
      const rawMetrics = computePhaseMetrics(features, phases, canonicalAnalysis.fps);
      for (const [name, metric] of Object.entries(canonicalAnalysis.metrics)) {
        expect(metric.value, name).toBeCloseTo((rawMetrics as Record<string, { value: number }>)[name].value, 6);
      }
    }
  });
});
