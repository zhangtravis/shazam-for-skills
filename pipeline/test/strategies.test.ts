import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { STRATEGIES, resolveStrategy, nearestLocalMaxBackward } from '../src/strategies';
import { detectPhases, PROTECTED_TEST_DEFAULT_PHASES } from '../src/keyEvents';
import { extractFeatureSeries, PROTECTED_TEST_DEFAULT_FRAME_SIGNALS } from '../src/features';
import { resolveLaterality } from '../src/laterality';
import type { SkillDefinition, PhaseDecl, FrameSignalDecl } from '../src/skill';
import type { FrameFeatures, FrameLandmarks } from '../src/types';
import {
  BASKETBALL_LATERALITY_CONFIG, REAL_CLIP_FRAMES, REAL_CLIP_FPS, REAL_CLIP_SIDE,
} from './fixtures';
import realWomanRight from './fixtures/real-clip-free-throw-woman-right.json';

const skill = JSON.parse(fs.readFileSync(
  path.join(
    path.dirname(new URL(import.meta.url).pathname),
    '..', '..', 'content', 'skills', 'basketball-free-throw.json',
  ),
  'utf8',
)) as SkillDefinition;

/** A minimal driver over `skill.phases`, in declared (resolution) order -
 * the same walk Task 5 moved into detectPhases itself. Reads each declared
 * signal straight off `FrameFeatures.values` (populated by
 * `extractFeatureSeries` from the same `skill`), independent of
 * detectPhases's own wiring, so this and detectPhases agreeing is a real
 * cross-check rather than two callers of the same internal helper. */
function locatePhasesFromDeclaration(
  phases: SkillDefinition['phases'],
  features: (FrameFeatures | null)[],
  fps: number,
): Record<string, number> {
  const idxs: number[] = [];
  features.forEach((f, i) => {
    if (f) idxs.push(i);
  });
  const resolved: Record<string, number> = {};
  for (const decl of phases) {
    const params = decl.params ?? {};
    const signalMap = new Map<number, number>();
    if (typeof params.signal === 'string') {
      for (const i of idxs) signalMap.set(i, features[i]!.values[params.signal]!);
    }
    resolved[decl.name] = resolveStrategy(decl.strategy)({
      features, idxs, signalMap, signalOf: (i) => signalMap.get(i)!, fps, params, resolved,
    });
  }
  return resolved;
}

describe('phase strategies', () => {
  it('registers the fixed library of strategies, including forward for golf', () => {
    expect(Object.keys(STRATEGIES).sort()).toEqual([
      'fixed_offset_after', 'global_extremum', 'initial_plateau', 'nearest_local_extremum_back',
      'nearest_local_extremum_forward',
    ]);
  });

  it('covers every strategy the basketball skill declares', () => {
    for (const decl of skill.phases) {
      expect(typeof STRATEGIES[decl.strategy], `phase ${decl.name}`).toBe('function');
    }
  });

  it('resolveStrategy throws a pointed error for an unknown name', () => {
    expect(() => resolveStrategy('nope')).toThrow(/unknown phase strategy "nope"/);
  });

  // keyEvents.ts's PROTECTED_TEST_DEFAULT_PHASES is STILL a hand
  // transcription of the skill file's phases[] - Task 5/7 renamed it (from
  // PHASE_DECLS) and repurposed it as detectPhases's fallback for the two
  // protected pre-refactor tests, but did not delete it, so the drift risk
  // 181fb35 guarded against is still live. `analyzeAttempt.ts` and
  // `analyzeReferenceClip.ts` both still call `detectPhases` without a
  // skill, i.e. through THIS array, in production - so a silent drift here
  // silently changes what a real user's attempt measures.
  //
  // Signal names are normalized through each side's own frameSignals[]
  // before comparing: the skill names the wrist-height signal "wristY", the
  // default names it "wristYImage" (see PROTECTED_TEST_DEFAULT_FRAME_SIGNALS'
  // doc comment) - that's a by-design display-name difference, not drift, so
  // a raw string comparison would fail for the wrong reason. Everything
  // else (strategy, extremum, seconds, from) is compared verbatim.
  it('keyEvents.ts PROTECTED_TEST_DEFAULT_PHASES is structurally identical to the skill file phases[]', () => {
    const fnOf = (frameSignals: FrameSignalDecl[], name: unknown): unknown =>
      typeof name === 'string' ? (frameSignals.find((d) => d.name === name)?.fn ?? name) : name;
    const normalize = (phases: PhaseDecl[], frameSignals: FrameSignalDecl[]) =>
      phases.map((p) => ({
        ...p,
        params: p.params ? { ...p.params, signal: fnOf(frameSignals, p.params.signal) } : p.params,
      }));
    expect(normalize(PROTECTED_TEST_DEFAULT_PHASES, PROTECTED_TEST_DEFAULT_FRAME_SIGNALS))
      .toEqual(normalize(skill.phases, skill.frameSignals));
  });
});

// R4: nearestLocalMaxBackward only ever searches for a MAX. A skill declaring
// `extremum: "min"` would otherwise get a max search and silently wrong
// phases, so the parameter has to be honoured or refused - never ignored.
describe('nearest_local_extremum_back - declared extremum must be honoured', () => {
  const args = {
    features: [],
    idxs: [0, 1, 2],
    signalMap: new Map([[0, 1], [1, 2], [2, 3]]),
    signalOf: (i: number) => i,
    fps: 24,
    params: { from: 'release', extremum: 'min' } as Record<string, string | number>,
    resolved: { release: 2 },
  };

  it('throws rather than silently running a max search for extremum: "min"', () => {
    expect(() => STRATEGIES.nearest_local_extremum_back!(args))
      .toThrow(/only supports extremum "max"/);
  });

  it('names the offending value in the error', () => {
    expect(() => STRATEGIES.nearest_local_extremum_back!(args)).toThrow(/"min"/);
  });

  it('accepts the declared "max"', () => {
    expect(() => STRATEGIES.nearest_local_extremum_back!({
      ...args, params: { from: 'release', extremum: 'max' },
    })).not.toThrow();
  });
});

// windowFrom (pipeline/src/strategies.ts) is module-private - not exported,
// on purpose, so it isn't a public API surface just for testing. Exercised
// here through nearest_local_extremum_back, the real strategy call path a
// skill file's declared `params.window` runs through, per the Global
// Constraints binding this task: "A declared-but-invalid option throws a
// pointed error. Never degrade silently - an invalid `window` must not
// quietly fall back to 9."
describe('nearest_local_extremum_back - declared-but-invalid window must throw, never fall back', () => {
  const windowArgs = {
    features: [],
    idxs: [0, 1, 2],
    signalMap: new Map([[0, 1], [1, 2], [2, 3]]),
    signalOf: (i: number) => i,
    fps: 24,
    resolved: { release: 2 },
  };

  it('window: -1 (negative) throws naming "window", not silently falling back to 9', () => {
    expect(() => STRATEGIES.nearest_local_extremum_back!({
      ...windowArgs, params: { from: 'release', extremum: 'max', window: -1 },
    })).toThrow(/"window" must be a positive integer, got -1/);
  });

  it('window: 0 throws naming "window", not silently falling back to 9', () => {
    expect(() => STRATEGIES.nearest_local_extremum_back!({
      ...windowArgs, params: { from: 'release', extremum: 'max', window: 0 },
    })).toThrow(/"window" must be a positive integer, got 0/);
  });

  it('window: 9.5 (non-integer) throws naming "window", not silently falling back to 9', () => {
    expect(() => STRATEGIES.nearest_local_extremum_back!({
      ...windowArgs, params: { from: 'release', extremum: 'max', window: 9.5 },
    })).toThrow(/"window" must be a positive integer, got 9\.5/);
  });

  it('window: "9" (a numeric-looking string) throws rather than coercing - the deliberate contract', () => {
    expect(() => STRATEGIES.nearest_local_extremum_back!({
      ...windowArgs, params: { from: 'release', extremum: 'max', window: '9' },
    })).toThrow(/"window" must be a positive integer, got "9"/);
  });

  it('window: undefined (absent) does not throw - falls back to the default 9 behaviour', () => {
    expect(() => STRATEGIES.nearest_local_extremum_back!({
      ...windowArgs, params: { from: 'release', extremum: 'max' },
    })).not.toThrow();
  });
});

// The extraction guarantee: strategies driven by the basketball declaration
// must reproduce detectPhases frame-for-frame on a real clip. Synthetic
// curves cannot catch a difference that only shows on noisy real data
// (CLAUDE.md: a real-clip assertion beats a synthetic one).
describe('reproduces detectPhases exactly on real clips', () => {
  it('free-throw-right', () => {
    const features = extractFeatureSeries(REAL_CLIP_FRAMES, REAL_CLIP_SIDE, skill);
    const fromDeclaration = locatePhasesFromDeclaration(skill.phases, features, REAL_CLIP_FPS);
    const fromDetectPhases = detectPhases(features, REAL_CLIP_FPS, skill);

    expect(fromDeclaration).toEqual({ ...fromDetectPhases });
    // Pinned so the equality above cannot pass by both sides degenerating.
    expect(fromDetectPhases).toEqual({ setup: 78, dip: 93, release: 115, followThrough: 122 });
  });

  // The clip whose release sits on a sharp V-shaped minimum - the case the
  // clipped smoothing window in nearestLocalMaxBackward exists for. If the
  // helper were rewritten from its comments rather than moved, this is the
  // clip that would disagree.
  it('free-throw-woman-right (sharp-minimum release)', () => {
    const frames = realWomanRight as unknown as FrameLandmarks[];
    const { side } = resolveLaterality(frames, BASKETBALL_LATERALITY_CONFIG);
    const features = extractFeatureSeries(frames, side, skill);
    const fromDeclaration = locatePhasesFromDeclaration(skill.phases, features, 30);
    const fromDetectPhases = detectPhases(features, 30, skill);

    expect(fromDeclaration).toEqual({ ...fromDetectPhases });
    expect(fromDetectPhases.dip).not.toBe(fromDetectPhases.release);
    expect(fromDetectPhases.setup).toBeLessThan(fromDetectPhases.dip);
  });
});

describe('individual strategies on real-clip signals', () => {
  const features = extractFeatureSeries(REAL_CLIP_FRAMES, REAL_CLIP_SIDE, skill);
  const idxs: number[] = [];
  features.forEach((f, i) => {
    if (f) idxs.push(i);
  });
  const wristY = new Map<number, number>(idxs.map((i) => [i, features[i]!.values.wristY!]));
  const base = {
    features, idxs, signalMap: wristY, signalOf: (i: number) => wristY.get(i)!, fps: REAL_CLIP_FPS,
  };

  // Image y is 0 at the top of the frame, so the MINIMUM wristY is the highest
  // hands - release. Locking the direction in: a "corrected" max would score
  // the lowest hands in the clip.
  it('global_extremum with extremum: "min" finds the argmin of the signal', () => {
    const found = STRATEGIES.global_extremum!({
      ...base, params: { signal: 'wristY', extremum: 'min' }, resolved: {},
    });
    let expected = idxs[0]!;
    for (const i of idxs) if (wristY.get(i)! < wristY.get(expected)!) expected = i;
    expect(found).toBe(expected);
  });

  it('global_extremum with extremum: "max" finds the argmax of the same signal', () => {
    const found = STRATEGIES.global_extremum!({
      ...base, params: { signal: 'wristY', extremum: 'max' }, resolved: {},
    });
    let expected = idxs[0]!;
    for (const i of idxs) if (wristY.get(i)! > wristY.get(expected)!) expected = i;
    expect(found).toBe(expected);
    expect(found).not.toBe(STRATEGIES.global_extremum!({
      ...base, params: { signal: 'wristY', extremum: 'min' }, resolved: {},
    }));
  });

  it('global_extremum throws rather than guessing at an unknown extremum', () => {
    expect(() => STRATEGIES.global_extremum!({
      ...base, params: { signal: 'wristY', extremum: 'lowest' }, resolved: {},
    })).toThrow(/extremum/);
  });

  it('fixed_offset_after adds seconds * fps to the anchor', () => {
    const found = STRATEGIES.fixed_offset_after!({
      ...base, params: { from: 'release', seconds: 0.3 }, resolved: { release: 100 },
    });
    expect(found).toBe(100 + Math.round(0.3 * REAL_CLIP_FPS));
  });

  it('fixed_offset_after clamps to the last detected frame instead of running past it', () => {
    const last = idxs[idxs.length - 1]!;
    const found = STRATEGIES.fixed_offset_after!({
      ...base, params: { from: 'release', seconds: 0.3 }, resolved: { release: last },
    });
    expect(found).toBe(last);
  });
});

describe('declarable smoothing window', () => {
  it('defaults to 9 when no window param is declared', () => {
    const idxs = Array.from({ length: 40 }, (_, i) => i);
    const values = new Map(idxs.map((i) => [i, Math.abs(i - 20)]));
    expect(nearestLocalMaxBackward(values, idxs, 39)).toBe(nearestLocalMaxBackward(values, idxs, 39, 9));
  });

  it('a wider window walks past jitter a narrow one stops on', () => {
    // A rising ramp with a single-frame bump at frame 25. Window 9 is narrow
    // enough that the bump survives smoothing and the backward walk commits
    // to it (lands on frame 21); window 25 erases it and the walk continues
    // to the real maximum at frame 20. This is the golf failure mode in
    // miniature - measured on pga-34s-44s, where W=9 collapsed
    // address/top/impact onto frames 216/217/220.
    //
    // The brief for this test specified a +0.5 bump at frame 30; verified by
    // direct calculation (both by hand and by running the implementation)
    // that a +0.5 bump anywhere on this ramp is too small relative to the
    // ramp's slope (1 unit/frame) to survive a window-9 average and create a
    // spurious reversal - window 9 and window 25 both land on 20 for that
    // input, so it does not actually exercise the "narrow window commits to
    // jitter" behavior this test is meant to guard. Recalibrated to +3 at
    // frame 25, which is the smallest round bump/position combination found
    // (by sweeping bump in [0.5..10] and position in [21..38]) that produces
    // differing outputs for window 9 vs 25 on this ramp.
    const idxs = Array.from({ length: 40 }, (_, i) => i);
    const values = new Map(idxs.map((i) => [i, i <= 20 ? i : 40 - i]));
    values.set(25, values.get(25)! + 3);
    expect(nearestLocalMaxBackward(values, idxs, 39, 9)).not.toBe(nearestLocalMaxBackward(values, idxs, 39, 25));
  });
});

describe('nearest_local_extremum_forward', () => {
  const idxs = Array.from({ length: 60 }, (_, i) => i);
  // Down, up, down: a local min at 20, a local max at 40.
  const tri = new Map(idxs.map((i) => [i, i <= 20 ? 20 - i : i <= 40 ? i - 20 : 60 - i]));

  it('walks forward to the nearest local minimum', () => {
    const f = STRATEGIES.nearest_local_extremum_forward;
    expect(f({ features: [], idxs, signalMap: tri, signalOf: (i) => tri.get(i)!, fps: 30,
      params: { signal: 's', from: 'start', extremum: 'min', window: 3 }, resolved: { start: 0 } })).toBeCloseTo(20, -1);
  });

  it('walks forward to the nearest local maximum', () => {
    const f = STRATEGIES.nearest_local_extremum_forward;
    expect(f({ features: [], idxs, signalMap: tri, signalOf: (i) => tri.get(i)!, fps: 30,
      params: { signal: 's', from: 'lo', extremum: 'max', window: 3 }, resolved: { lo: 20 } })).toBeCloseTo(40, -1);
  });

  it('stops at the FIRST reversal and never re-extends to a more extreme value further on', () => {
    // Two maxima: a near one at 10, a bigger one at 50. A walk that tracked a
    // running best would skip to 50. The first-reversal rule must return 10 -
    // the same failure documented in docs/PIPELINE.md 6.1-6.2 for the
    // backward walk.
    const m = new Map(idxs.map((i) => [i, i <= 10 ? i : i <= 20 ? 20 - i : i <= 50 ? (i - 20) * 2 : 60 - i]));
    const f = STRATEGIES.nearest_local_extremum_forward;
    expect(f({ features: [], idxs, signalMap: m, signalOf: (i) => m.get(i)!, fps: 30,
      params: { signal: 's', from: 'start', extremum: 'max', window: 3 }, resolved: { start: 0 } })).toBeLessThan(20);
  });

  it('stops at the FIRST reversal for a minimum too, and never re-extends to a deeper one further on', () => {
    // Mirror of the two-maxima trap, negated: a shallow near minimum at 10
    // (-10), a deeper one further forward at 50 (-60). Golf's `impact` phase
    // uses extremum: 'min', so this branch needs its own trap, not just the
    // max one above.
    const m = new Map(idxs.map((i) => [
      i, i <= 10 ? -i : i <= 20 ? i - 20 : i <= 50 ? -(i - 20) * 2 : i - 60,
    ]));
    const f = STRATEGIES.nearest_local_extremum_forward;
    expect(f({ features: [], idxs, signalMap: m, signalOf: (i) => m.get(i)!, fps: 30,
      params: { signal: 's', from: 'start', extremum: 'min', window: 3 }, resolved: { start: 0 } })).toBeLessThan(20);
  });

  it('refuses an extremum it does not implement, rather than guessing', () => {
    const f = STRATEGIES.nearest_local_extremum_forward;
    expect(() => f({ features: [], idxs, signalMap: tri, signalOf: (i) => tri.get(i)!, fps: 30,
      params: { signal: 's', from: 'start', extremum: 'sideways' }, resolved: { start: 0 } })).toThrow(/extremum/);
  });

  it('returns an out-of-idxs anchor unchanged instead of silently landing on the clip\'s last frame (max)', () => {
    // idxs.indexOf(999) is -1. idxs.slice(-1) would silently become the
    // NON-empty [59] (the clip's last frame) rather than the empty no-op the
    // backward walk gets from idxs.slice(0, -1 + 1) === []. The forward walk
    // must guard this explicitly to stay symmetric with the backward walk.
    const f = STRATEGIES.nearest_local_extremum_forward;
    expect(f({ features: [], idxs, signalMap: tri, signalOf: (i) => tri.get(i)!, fps: 30,
      params: { signal: 's', from: 'ghost', extremum: 'max', window: 3 }, resolved: { ghost: 999 } })).toBe(999);
  });

  it('returns an out-of-idxs anchor unchanged instead of silently landing on the clip\'s last frame (min)', () => {
    const f = STRATEGIES.nearest_local_extremum_forward;
    expect(f({ features: [], idxs, signalMap: tri, signalOf: (i) => tri.get(i)!, fps: 30,
      params: { signal: 's', from: 'ghost', extremum: 'min', window: 3 }, resolved: { ghost: 999 } })).toBe(999);
  });
});

describe('initial_plateau', () => {
  it('returns the last frame of the initial still period', () => {
    // Flat for 30 frames, then rises. The plateau ends at ~frame 30.
    const idxs = Array.from({ length: 90 }, (_, i) => i);
    const v = new Map(idxs.map((i) => [i, i < 30 ? 0.5 : 0.5 - (i - 30) * 0.01]));
    const f = STRATEGIES.initial_plateau;
    const got = f({ features: [], idxs, signalMap: v, signalOf: (i) => v.get(i)!, fps: 30,
      params: { signal: 's', window: 5 }, resolved: {} });
    expect(got).toBeGreaterThan(20);
    expect(got).toBeLessThan(45);
  });

  // window: 1 (no smoothing) rather than the previous window: 3, which was
  // vacuous: with window 3, smoothing's own boundary truncation at frame 0
  // (an asymmetric 2-point average instead of a centered 3-point one) pulls
  // smoothed(0) down enough that smoothed(1) falls back within tolerance of
  // it, so the reference implementation walked one frame PAST 0 and the
  // fixture only passed because the assertion happened to also accept that
  // wrong answer. Verified by hand and in a standalone simulation before
  // writing this: with window 3 the walk lands on frame 1, not 0. window 1
  // removes the smoothing distortion entirely, so the test actually checks
  // what it claims - a signal with no plateau stops on the very first frame.
  it('returns the first frame when the signal moves immediately', () => {
    const idxs = Array.from({ length: 60 }, (_, i) => i);
    const v = new Map(idxs.map((i) => [i, 1 - i * 0.02]));
    const f = STRATEGIES.initial_plateau;
    expect(f({ features: [], idxs, signalMap: v, signalOf: (i) => v.get(i)!, fps: 30,
      params: { signal: 's', tolerance: 0.01, window: 1 }, resolved: {} })).toBe(0);
  });

  it('rejects a tolerance outside 0..1 rather than silently clamping', () => {
    const idxs = [0, 1, 2];
    const v = new Map(idxs.map((i) => [i, 1]));
    const f = STRATEGIES.initial_plateau;
    expect(() => f({ features: [], idxs, signalMap: v, signalOf: (i) => v.get(i)!, fps: 30,
      params: { signal: 's', tolerance: 1.5 }, resolved: {} })).toThrow(/tolerance/);
  });
});
