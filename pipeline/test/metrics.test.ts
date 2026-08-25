import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { computePhaseMetrics, followThroughHoldSeconds, PROTECTED_TEST_DEFAULT_METRICS } from '../src/metrics';
import { PROTECTED_TEST_DEFAULT_FRAME_SIGNALS } from '../src/features';
import type { FrameFeatures, Phases } from '../src/types';
import type { SkillDefinition, MetricDecl, FrameSignalDecl } from '../src/skill';

const skill = JSON.parse(fs.readFileSync(
  path.join(
    path.dirname(new URL(import.meta.url).pathname),
    '..', '..', 'content', 'skills', 'basketball-free-throw.json',
  ),
  'utf8',
)) as SkillDefinition;

function baseFrame(overrides: Partial<Record<string, number>> = {}, frameIdx = 0): FrameFeatures {
  return {
    frameIdx,
    timestampMs: (frameIdx / 24) * 1000,
    values: {
      elbowAngle: 100,
      kneeAngle: 150,
      elbowFlare: 10,
      stanceWidthRatio: 1,
      wristYImage: 0.5,
      armVisibility: 1,
      legVisibility: 1,
      stanceVisibility: 1,
      ...overrides,
    },
  };
}

const PHASES: Phases = { setup: 5, dip: 10, release: 15, followThrough: 20 };

describe('computePhaseMetrics - visibility-gated frame selection', () => {
  it('uses the literal phase frame when its visibility is already good', () => {
    const features: (FrameFeatures | null)[] = Array.from({ length: 25 }, (_, i) => baseFrame({ elbowAngle: 100 + i }, i));
    const metrics = computePhaseMetrics(features, PHASES, 24);
    expect(metrics.elbowAngle!.value).toBe(100 + PHASES.setup!);
  });

  it('substitutes a nearby, better-visible frame when the exact phase frame is occluded/blurred', () => {
    const features: (FrameFeatures | null)[] = Array.from({ length: 25 }, (_, i) => baseFrame({ elbowAngle: 100 + i }, i));
    // release frame (15) and the frame just before it are both occluded
    // (motion blur through the moment of release is a real, common case) -
    // frame 16 is the nearest clean one.
    features[14] = baseFrame({ elbowAngle: 888, armVisibility: 0.1 }, 14);
    features[15] = baseFrame({ elbowAngle: 999, armVisibility: 0.1 }, 15); // if this leaked through, the test would see 999
    features[16] = baseFrame({ elbowAngle: 123, armVisibility: 0.95 }, 16);

    const metrics = computePhaseMetrics(features, PHASES, 24);
    expect(metrics.releaseElbowExtension!.value).toBe(123);
    expect(metrics.releaseElbowExtension!.value).not.toBe(999);
  });

  it('prefers the closer of two acceptable frames, not just the first one scanned', () => {
    const features: (FrameFeatures | null)[] = Array.from({ length: 25 }, (_, i) => baseFrame({ kneeAngle: 100 + i }, i));
    features[10] = baseFrame({ kneeAngle: 500, legVisibility: 0.1 }, 10); // dip frame, bad
    features[9] = baseFrame({ kneeAngle: 111, legVisibility: 0.9 }, 9); // 1 away, good
    features[7] = baseFrame({ kneeAngle: 222, legVisibility: 0.99 }, 7); // 3 away, even better visibility but farther

    const metrics = computePhaseMetrics(features, PHASES, 24);
    // nearest acceptable frame wins over a farther, marginally-more-visible one
    expect(metrics.kneeBend!.value).toBe(111);
  });

  it('falls back to the best available frame in the search window rather than failing outright if nothing clears the threshold', () => {
    const features: (FrameFeatures | null)[] = Array.from({ length: 25 }, (_, i) => baseFrame({ kneeAngle: 100 + i, legVisibility: 0.2 }, i));
    features[12] = baseFrame({ kneeAngle: 777, legVisibility: 0.4 }, 12); // best of a bad bunch, within radius 3 of dip=10
    const metrics = computePhaseMetrics(features, PHASES, 24);
    expect(metrics.kneeBend!.value).toBe(777);
  });

  it('lets independent metrics at the same nominal phase resolve to different source frames', () => {
    // both elbowAngle and stanceWidthRatio are "setup" metrics, but their
    // visibility groups (arm vs. stance) can diverge frame to frame.
    const features: (FrameFeatures | null)[] = Array.from({ length: 25 }, (_, i) =>
      baseFrame({ elbowAngle: 100 + i, stanceWidthRatio: 1 + i * 0.01 }, i));
    // At setup (frame 5) the arm is occluded but the stance (ankles +
    // shoulders) is fine. Frame 4's arm is also occluded, so frame 6 is the
    // nearest clean arm frame - while stanceWidthRatio stays on frame 5.
    features[4] = baseFrame({ elbowAngle: 888, armVisibility: 0.1, stanceWidthRatio: 1.04, stanceVisibility: 0.9 }, 4);
    features[5] = baseFrame({ elbowAngle: 999, armVisibility: 0.1, stanceWidthRatio: 1.05, stanceVisibility: 0.9 }, 5);
    features[6] = baseFrame({ elbowAngle: 106, armVisibility: 0.9, stanceWidthRatio: 1.06, stanceVisibility: 0.9 }, 6);

    const metrics = computePhaseMetrics(features, PHASES, 24);
    expect(metrics.elbowAngle!.value).toBe(106); // substituted, arm was occluded at 4 and 5
    expect(metrics.stanceWidthRatio!.value).toBeCloseTo(1.05, 5); // kept frame 5, stance was fine there
  });

  it('throws if the phase frame itself has no detection at all (not just poor visibility)', () => {
    const features: (FrameFeatures | null)[] = Array.from({ length: 25 }, (_, i) => baseFrame({}, i));
    features[PHASES.dip!] = null;
    expect(() => computePhaseMetrics(features, PHASES, 24)).toThrow();
  });
});

// metrics.ts's PROTECTED_TEST_DEFAULT_METRICS is STILL a hand transcription
// of the skill file's metrics[] - nothing else asserts the two agree, and
// `analyzeAttempt.ts`/`analyzeReferenceClip.ts` (every real user attempt)
// go through THIS array in production, not the skill file. A behavioural
// test alone cannot catch a corrupted tolerance block here: `diff.ts` reads
// `.tolerance` from a caller-supplied `MetricToleranceProfile`, not from
// this array, so nothing downstream of computePhaseMetrics would even
// notice `{ tolerance: 999, ceiling: 9999 }` sneaking in.
//
// `signal`/`visibility` are normalized through each side's own
// frameSignals[] before comparing, same reasoning as strategies.test.ts's
// PROTECTED_TEST_DEFAULT_PHASES check: the skill names the wrist-height
// signal "wristY" (only followThroughHold references it), the default
// names it "wristYImage" - a by-design display-name difference, not drift.
describe('metrics.ts PROTECTED_TEST_DEFAULT_METRICS vs. the skill file', () => {
  const fnOf = (frameSignals: FrameSignalDecl[], name: unknown): unknown =>
    typeof name === 'string' ? (frameSignals.find((d) => d.name === name)?.fn ?? name) : name;
  const normalize = (metrics: MetricDecl[], frameSignals: FrameSignalDecl[]) =>
    metrics.map((m) => ({
      ...m,
      signal: fnOf(frameSignals, m.signal),
      visibility: fnOf(frameSignals, m.visibility),
    }));

  it('is structurally identical to the skill file metrics[]', () => {
    expect(normalize(PROTECTED_TEST_DEFAULT_METRICS, PROTECTED_TEST_DEFAULT_FRAME_SIGNALS))
      .toEqual(normalize(skill.metrics, skill.frameSignals));
  });
});

describe('followThroughHoldSeconds', () => {
  it('counts frames until the wrist drops past the margin', () => {
    const features: (FrameFeatures | null)[] = [
      baseFrame({ wristYImage: 0.2 }, 0),
      baseFrame({ wristYImage: 0.21 }, 1),
      baseFrame({ wristYImage: 0.22 }, 2),
      baseFrame({ wristYImage: 0.4 }, 3), // drops well past margin
    ];
    expect(followThroughHoldSeconds(features, 0, 24, 'wristYImage', 0.05)).toBeCloseTo(3 / 24, 5);
  });
});
