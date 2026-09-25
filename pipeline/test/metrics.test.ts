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

function makeFeatures(at: Record<number, Record<string, number>>): (FrameFeatures | null)[] {
  const max = Math.max(...Object.keys(at).map(Number));
  const out: (FrameFeatures | null)[] = Array.from({ length: max + 1 }, () => null);
  for (const [i, values] of Object.entries(at)) out[Number(i)] = { values } as FrameFeatures;
  return out;
}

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

  it('recovers via the same nearby-frame search when the phase frame itself has no detection at all, not just poor visibility', () => {
    // A real dropout (motion blur/occlusion), not a bad-visibility frame -
    // bestVisibleFrameNear must run BEFORE any "is this frame detected" gate,
    // or a one-frame gap around a fixed_offset_after phase (basketball's
    // followThrough, tennis's finish - neither is constrained to a detected
    // index the way every other phase strategy is) fails outright instead of
    // reading the perfectly good neighbour one frame away.
    const features: (FrameFeatures | null)[] = Array.from({ length: 25 }, (_, i) => baseFrame({ kneeAngle: 100 + i }, i));
    features[PHASES.dip!] = null;
    const metrics = computePhaseMetrics(features, PHASES, 24);
    expect(metrics.kneeBend!.value).toBe(100 + (PHASES.dip! - 1)); // nearest detected frame, one away
  });

  it('still throws when a gap wider than the search radius swallows the phase frame entirely', () => {
    const features: (FrameFeatures | null)[] = Array.from({ length: 25 }, (_, i) => baseFrame({ kneeAngle: 100 + i }, i));
    for (let i = PHASES.dip! - 4; i <= PHASES.dip! + 4; i++) features[i] = null; // wider than VISIBILITY_SEARCH_RADIUS (3) on both sides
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

  it('counts frames until the signal rises past the margin, when direction is "below"', () => {
    // An up-positive height signal (e.g. golf's hand height) DROPS out of the
    // hold, so the "no longer holding" edge is the signal rising back up -
    // the mirror image of the wristYImage (down-positive) case above.
    const features: (FrameFeatures | null)[] = [
      baseFrame({ wristYImage: 0.8 }, 0),
      baseFrame({ wristYImage: 0.79 }, 1),
      baseFrame({ wristYImage: 0.78 }, 2),
      baseFrame({ wristYImage: 0.6 }, 3), // rises well past margin
    ];
    expect(followThroughHoldSeconds(features, 0, 24, 'wristYImage', 0.05, 'below')).toBeCloseTo(3 / 24, 5);
  });
});

describe('two-phase displacement metrics', () => {
  it('computes signal(phase) - signal(baselinePhase), normalized', () => {
    // t differs between the two phases (0.20 vs 0.25) on purpose: if
    // normalizeBy were read from the wrong phase (phase instead of
    // baselinePhase) the divisor would silently change and this assertion
    // would catch it. An earlier draft of this fixture used the same t at
    // both phases, which made that mutation undetectable - fixed here.
    const features = makeFeatures({ 10: { x: 0.40, t: 0.20 }, 30: { x: 0.46, t: 0.25 } });
    const skill = { metrics: [{
      name: 'drift', label: 'Drift', unit: 'ratio' as const, phase: 'late', signal: 'x',
      baselinePhase: 'early', normalizeBy: 't',
      tolerance: { tolerance: 0.05, ceiling: 0.1, min: -1 },
    }] };
    const out = computePhaseMetrics(features, { early: 10, late: 30 }, 30, skill);
    expect(out.drift.value).toBeCloseTo((0.46 - 0.40) / 0.20, 6);
  });

  it('throws a pointed error when baselinePhase names a phase the skill did not declare', () => {
    const features = makeFeatures({ 10: { x: 0.4, t: 0.2 }, 30: { x: 0.46, t: 0.2 } });
    const skill = { metrics: [{
      name: 'drift', label: 'Drift', unit: 'ratio' as const, phase: 'late', signal: 'x',
      baselinePhase: 'nope', normalizeBy: 't',
      tolerance: { tolerance: 0.05, ceiling: 0.1, min: -1 },
    }] };
    expect(() => computePhaseMetrics(features, { early: 10, late: 30 }, 30, skill)).toThrow(/nope/);
  });
});

describe('sampleRadiusSeconds: a metric read as the median around its phase frame', () => {
  const elbow = (extra: Partial<MetricDecl> = {}) => ({ metrics: [{
    name: 'elbow', label: 'Elbow', unit: 'deg' as const, phase: 'contact', signal: 'e', visibility: 'v',
    tolerance: { tolerance: 10, ceiling: 20, min: 0 }, ...extra,
  }] });

  it('rejects a one-frame outlier: median of the phase frame and its neighbours', () => {
    // Measured on a phone forehand (IMG_1015): the elbow read 148, 105, 126
    // across three frames 33ms apart at contact - motion blur, not an arm.
    const features = makeFeatures({ 9: { e: 148, v: 1 }, 10: { e: 105, v: 1 }, 11: { e: 126, v: 1 } });
    expect(computePhaseMetrics(features, { contact: 10 }, 30, elbow()).elbow!.value).toBe(105);
    expect(computePhaseMetrics(features, { contact: 10 }, 30, elbow({ sampleRadiusSeconds: 1 / 30 })).elbow!.value).toBe(126);
  });

  it('scales the window with frame rate, so slow motion covers the same moment', () => {
    // 120fps: 1/30s either side is 4 frames each side.
    const at: Record<number, Record<string, number>> = {};
    for (let k = 0; k <= 20; k++) at[k] = { e: k === 10 ? 10 : 100 + k, v: 1 };
    const features = makeFeatures(at);
    // Window 6..14: 106, 107, 108, 109, [10], 111, 112, 113, 114 - the
    // outlier sorts to the bottom and the median is the fifth value, 109.
    const value = computePhaseMetrics(features, { contact: 10 }, 120, elbow({ sampleRadiusSeconds: 1 / 30 })).elbow!.value;
    expect(value).toBe(109);
  });

  it('skips poorly tracked and undetected frames in the window', () => {
    const features = makeFeatures({ 9: { e: 60, v: 0.1 }, 10: { e: 120, v: 1 }, 12: { e: 124, v: 1 } });
    // Frame 11 is undetected, frame 9 badly tracked: only 120 counts.
    expect(computePhaseMetrics(features, { contact: 10 }, 30, elbow({ sampleRadiusSeconds: 1 / 30 })).elbow!.value).toBe(120);
  });
});

describe('hold metrics are not hardcoded to release', () => {
  it('throws rather than silently reading undefined when holdFrom is missing on a unit-s metric', () => {
    const features = makeFeatures({ 10: { wristY: 0.4 } });
    const skill = { metrics: [{
      name: 'hold', label: 'Hold', unit: 's' as const, phase: 'end', signal: 'wristY',
      tolerance: { tolerance: 0.1, ceiling: 0.3, min: 0 },
    }] };
    expect(() => computePhaseMetrics(features, { end: 10 }, 30, skill)).toThrow(/holdFrom/);
  });

  it('still throws for missing holdFrom even when the skill happens to have a resolved "release" phase', () => {
    // The fixture above (phases = { end: 10 }, no "release" key) cannot by
    // itself prove the missing-holdFrom guard fires FIRST: a buggy
    // implementation that falls back to `phases.release` when `holdFrom` is
    // absent would, on that fixture, still throw - just from the SECOND
    // guard ("release" is undefined too) - and that error's text happens to
    // also contain "holdFrom", so it still matches /holdFrom/ by accident.
    // Here "release" IS a resolved phase, so a fallback-to-release bug would
    // silently compute a value instead of throwing at all - only the
    // explicit "no holdFrom declared" guard catches this.
    const features = makeFeatures({ 10: { wristY: 0.4 }, 15: { wristY: 0.4 } });
    const skill = { metrics: [{
      name: 'hold', label: 'Hold', unit: 's' as const, phase: 'end', signal: 'wristY',
      tolerance: { tolerance: 0.1, ceiling: 0.3, min: 0 },
    }] };
    expect(() => computePhaseMetrics(features, { end: 10, release: 15 }, 30, skill)).toThrow(/holdFrom/);
  });
});
