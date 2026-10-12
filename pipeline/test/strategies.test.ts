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
      'fixed_offset_after', 'global_extremum', 'global_extremum_after', 'initial_plateau',
      'nearest_local_extremum_back', 'nearest_local_extremum_forward',
      'shot_dip', 'shot_setup',
      'spike_contact', 'spike_plant',
      'stroke_backswing_top', 'stroke_backswing_top_v2', 'stroke_contact', 'stroke_contact_v2', 'stroke_finish', 'stroke_finish_v2', 'stroke_ready', 'stroke_ready_v2',
      'swing_address', 'swing_finish', 'swing_impact', 'swing_top',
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
  // Since 2026-09-15 the skill file locates setup and dip with shot.ts
  // (shot_setup / shot_dip) - the old chain put both mid-dribble on real
  // clips. The protected defaults keep the old chain on purpose: the tests
  // they exist for build raw FrameFeatures with no `values` bag and pin its
  // behaviour. So the two must agree on release and followThrough, and must
  // differ on exactly setup and dip.
  it('keyEvents.ts PROTECTED_TEST_DEFAULT_PHASES matches the skill file except the shot.ts setup/dip', () => {
    const fnOf = (frameSignals: FrameSignalDecl[], name: unknown): unknown =>
      typeof name === 'string' ? (frameSignals.find((d) => d.name === name)?.fn ?? name) : name;
    const normalize = (phases: PhaseDecl[], frameSignals: FrameSignalDecl[]) =>
      phases
        .filter((p) => p.name === 'release' || p.name === 'followThrough')
        .map((p) => ({
          ...p,
          params: p.params ? { ...p.params, signal: fnOf(frameSignals, p.params.signal) } : p.params,
        }));
    expect(normalize(PROTECTED_TEST_DEFAULT_PHASES, PROTECTED_TEST_DEFAULT_FRAME_SIGNALS))
      .toEqual(normalize(skill.phases, skill.frameSignals));
    expect(skill.phases.map((p) => p.name)).toEqual(PROTECTED_TEST_DEFAULT_PHASES.map((p) => p.name));
    expect(skill.phases.find((p) => p.name === 'setup')?.strategy).toBe('shot_setup');
    expect(skill.phases.find((p) => p.name === 'dip')?.strategy).toBe('shot_dip');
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
    // setup 84: ball held at the waist, legs straight; dip 107: knees at their
    // deepest, ball rising to the set point - both read off the video.
    expect(fromDetectPhases).toEqual({ setup: 84, dip: 107, release: 115, followThrough: 122 });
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

  it('global_extremum_after finds the argmax from the anchor onward, ignoring an earlier larger value', () => {
    const anchor = idxs[Math.floor(idxs.length / 2)]!;
    // Seed a value BEFORE the anchor that is larger than anything after it -
    // this is exactly the shape that breaks unrestricted global_extremum
    // (an early setup wobble) and exactly what this strategy exists to rule
    // out by construction.
    const rigged = new Map(wristY);
    const before = idxs[0]!;
    const maxAfterAnchor = Math.max(...idxs.filter((i) => i >= anchor).map((i) => wristY.get(i)!));
    rigged.set(before, maxAfterAnchor + 1000);
    // The genuine post-anchor peak is a PLATEAU (9 consecutive frames, at
    // least as wide as the default smoothing window this strategy now
    // applies - see its own doc comment on why raw-signal search was wrong
    // for a noisy velocity-style signal), not a single-frame spike: a
    // smoothed center frame of a plateau this wide samples only plateau
    // frames, so the expected answer doesn't depend on smoothing's exact
    // edge behaviour, only on "restricted to search after the anchor" -
    // the actual thing this test verifies.
    const plateauCenter = idxs[Math.floor((idxs.indexOf(anchor) + idxs.length) / 2)]!;
    const plateauValue = maxAfterAnchor + 500;
    const plateauStart = idxs.indexOf(plateauCenter) - 4;
    for (let j = plateauStart; j <= plateauStart + 8; j++) rigged.set(idxs[j]!, plateauValue);
    const found = STRATEGIES.global_extremum_after!({
      ...base, signalMap: rigged, signalOf: (i) => rigged.get(i)!,
      params: { signal: 'wristY', extremum: 'max', from: 'backswingTop' }, resolved: { backswingTop: anchor },
    });
    expect(found).not.toBe(before);
    expect(rigged.get(found)).toBe(plateauValue);
  });

  it('global_extremum_after throws if its anchor phase has not been located yet', () => {
    expect(() => STRATEGIES.global_extremum_after!({
      ...base, params: { signal: 'wristY', extremum: 'max', from: 'backswingTop' }, resolved: {},
    })).toThrow(/backswingTop/);
  });

  // Added for golf (real organic phone footage): hand height's true global
  // max after `address` is sometimes the follow-through/finish, not the top
  // of backswing - a high, extended finish can out-reach a more compact
  // backswing. A real-time bound (seconds * fps) was tried and rejected: it
  // does not generalize across golf's own real-time vs slow-motion reference
  // fixtures, since the same real motion spans far more frames in slow
  // motion. `maxFrameFraction` bounds proportionally to frames actually
  // remaining in the clip instead.
  it('global_extremum_after with maxFrameFraction ignores a later, larger value outside the fraction', () => {
    const anchor = idxs[Math.floor(idxs.length / 2)]!;
    const lastIdx = idxs[idxs.length - 1]!;
    const rigged = new Map(wristY);
    // a plausible "top" plateau just after the anchor...
    const nearPeakIdx = idxs[idxs.indexOf(anchor) + 3]!;
    const nearPeakValue = Math.max(...idxs.map((i) => wristY.get(i)!)) + 100;
    for (let j = idxs.indexOf(nearPeakIdx) - 2; j <= idxs.indexOf(nearPeakIdx) + 2; j++) rigged.set(idxs[j]!, nearPeakValue);
    // ...and a bigger, later "finish" spike near the very end of the clip
    rigged.set(lastIdx, nearPeakValue + 1000);
    const found = STRATEGIES.global_extremum_after!({
      ...base, signalMap: rigged, signalOf: (i) => rigged.get(i)!,
      params: { signal: 'wristY', extremum: 'max', from: 'backswingTop', maxFrameFraction: 0.2 }, resolved: { backswingTop: anchor },
    });
    expect(rigged.get(found)).toBe(nearPeakValue); // not the bigger, later spike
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

  // Added for golf (real organic phone footage, scripts/harvest-inbox/golf/):
  // a brief practice waggle - a short rise-and-return - right at the start of
  // the clip, followed by the real, much longer address stance. Without
  // minLengthFrames, the walk-from-frame-0 default reads the waggle's own
  // brief plateau as "the" initial period.
  it('minLengthFrames: default (1) accepts the first plateau found, however short', () => {
    // flat 0-4, waggle rises 5-9, flat (real address) 10-39, rises after 40
    const idxs = Array.from({ length: 60 }, (_, i) => i);
    const v = new Map(idxs.map((i) => {
      if (i < 5) return [i, 0.5];
      if (i < 10) return [i, 0.5 + (i - 4) * 0.03]; // waggle up to ~0.65
      if (i < 40) return [i, 0.5];
      return [i, 0.5 + (i - 39) * 0.02];
    }));
    const f = STRATEGIES.initial_plateau;
    const got = f({ features: [], idxs, signalMap: v, signalOf: (i) => v.get(i)!, fps: 30,
      params: { signal: 's', window: 1, tolerance: 0.05 }, resolved: {} });
    expect(got).toBeLessThan(10); // stuck inside/near the waggle, not the real address
  });

  it('minLengthFrames: skips a too-short plateau and finds the real, longer one after it', () => {
    const idxs = Array.from({ length: 60 }, (_, i) => i);
    const v = new Map(idxs.map((i) => {
      if (i < 5) return [i, 0.5];
      if (i < 10) return [i, 0.5 + (i - 4) * 0.03];
      if (i < 40) return [i, 0.5];
      return [i, 0.5 + (i - 39) * 0.02];
    }));
    const f = STRATEGIES.initial_plateau;
    const got = f({ features: [], idxs, signalMap: v, signalOf: (i) => v.get(i)!, fps: 30,
      params: { signal: 's', window: 1, tolerance: 0.05, minLengthFrames: 15 }, resolved: {} });
    expect(got).toBeGreaterThanOrEqual(35);
    expect(got).toBeLessThan(40);
  });

  it('minLengthFrames: falls back to the longest run found, not the clip\'s last frame, when no run meets the minimum', () => {
    // Every plateau in this clip is short (a rushed swing with barely a pause) - none reaches 30.
    const idxs = Array.from({ length: 60 }, (_, i) => i);
    const v = new Map(idxs.map((i) => [i, 0.5 + Math.floor(i / 8) * 0.2])); // steps every 8 frames
    const f = STRATEGIES.initial_plateau;
    const got = f({ features: [], idxs, signalMap: v, signalOf: (i) => v.get(i)!, fps: 30,
      params: { signal: 's', window: 1, tolerance: 0.05, minLengthFrames: 30 }, resolved: {} });
    expect(got).toBeLessThan(59); // NOT the literal last frame
  });

  // Added for golf: a real clip's hand height drifted 0.49 -> 0.46 over 90
  // visually-still frames (natural sway, not jitter) - genuine, sustained
  // drift that a fixed-anchor tolerance check cannot survive no matter how
  // long the run, because it eventually accumulates past any fixed budget.
  it('lagFrames: default (unbounded) cannot sustain a 60-frame run under a slow but genuine drift', () => {
    const idxs = Array.from({ length: 100 }, (_, i) => i);
    // Drift of 0.000222/frame pre-90 (total 0.02 over 90 frames), then a real,
    // fast rise (0.05/frame) after frame 90 - range ~0.52, tol (2%) ~0.0104.
    // A fixed-anchor run breaks once cumulative drift exceeds tol, at ~frame 47.
    const v = new Map(idxs.map((i) => [i, i < 90 ? 0.5 - i * 0.000222 : 0.4800 + (i - 90) * 0.05]));
    const f = STRATEGIES.initial_plateau;
    const got = f({ features: [], idxs, signalMap: v, signalOf: (i) => v.get(i)!, fps: 30,
      params: { signal: 's', window: 1, tolerance: 0.02, minLengthFrames: 60 }, resolved: {} });
    expect(got).toBeLessThan(89); // never reaches the real address (frame 89), unlike the lagFrames case below
  });

  it('lagFrames: a short lag survives the same slow drift by comparing to a recent point instead of a fixed start', () => {
    const idxs = Array.from({ length: 100 }, (_, i) => i);
    const v = new Map(idxs.map((i) => [i, i < 90 ? 0.5 - i * 0.000222 : 0.4800 + (i - 90) * 0.05]));
    const f = STRATEGIES.initial_plateau;
    const got = f({ features: [], idxs, signalMap: v, signalOf: (i) => v.get(i)!, fps: 30,
      params: { signal: 's', window: 1, tolerance: 0.02, minLengthFrames: 60, lagFrames: 10 }, resolved: {} });
    expect(got).toBeGreaterThanOrEqual(88);
    expect(got).toBeLessThanOrEqual(90);
  });

  // Added for golf (real organic phone footage): on IMG_9735 the true
  // address plateau (frames ~0-31) got fragmented by smoothing into runs
  // each individually short of minLengthFrames, while the clip's chaotic
  // follow-through happened to smooth into a coincidentally longer flat-
  // looking run near the end - the unbounded "longest run anywhere"
  // fallback picked that one. Both runs below are short of minLengthFrames
  // (25) on purpose, so the fallback path is what's under test; the later
  // run (frames 80-99, length 20) is deliberately longer than the early one
  // (frames 0-14, length 15) to reproduce exactly that shape.
  it('maxFallbackFraction: default (1.0, unbounded) fallback picks the longer late run over the true early plateau', () => {
    const idxs = Array.from({ length: 100 }, (_, i) => i);
    const v = new Map<number, number>();
    for (let i = 0; i < 15; i++) v.set(i, 0);
    for (let i = 15; i < 80; i++) v.set(i, i % 2 === 0 ? 1000 : -1000); // no run here can reach 15 frames
    for (let i = 80; i < 100; i++) v.set(i, 500);
    const f = STRATEGIES.initial_plateau;
    const got = f({ features: [], idxs, signalMap: v, signalOf: (i) => v.get(i)!, fps: 30,
      params: { signal: 's', window: 1, tolerance: 0.05, minLengthFrames: 25 }, resolved: {} });
    expect(got).toBe(99); // the late 20-frame run wins on length alone
  });

  it('maxFallbackFraction: bounding the fallback search excludes the late run, correctly returning the early plateau instead', () => {
    const idxs = Array.from({ length: 100 }, (_, i) => i);
    const v = new Map<number, number>();
    for (let i = 0; i < 15; i++) v.set(i, 0);
    for (let i = 15; i < 80; i++) v.set(i, i % 2 === 0 ? 1000 : -1000);
    for (let i = 80; i < 100; i++) v.set(i, 500);
    const f = STRATEGIES.initial_plateau;
    const got = f({ features: [], idxs, signalMap: v, signalOf: (i) => v.get(i)!, fps: 30,
      params: { signal: 's', window: 1, tolerance: 0.05, minLengthFrames: 25, maxFallbackFraction: 0.5 }, resolved: {} });
    expect(got).toBe(14); // the late run starts at 80% through - excluded, early run wins instead
  });
});

// ---------------------------------------------------------------------------
// Anchor collapse: a phase reported at exactly the frame it was anchored on.
//
// Both anchor-relative walks seed `bestIdx` to the anchor and stop at the
// first non-improving step, so if that very FIRST comparison fails they return
// the anchor unchanged - silently, as a plausible-looking frame index rather
// than an error. On the results card two phases then share one still, which
// reads to the athlete as "the setup phase wasn't detected".
//
// The first comparison is the fragile one because it is the only comparison
// involving the anchor, and the anchor's smoothed value can never have the
// same window shape as its neighbour's: the series handed to `smooth` is
// truncated AT the anchor, so the anchor sits at an edge and gets a one-sided
// window while the neighbour one step into the search gets a wider one.
//
// There are TWO distinct clip shapes that break that comparison, and they
// break it under OPPOSITE windowing choices - which is why no choice of window
// fixes this and the walk itself had to become tolerant instead:
//
//   plateau into the anchor  -> broken by TRUNCATED smoothing (the one-sided
//                               window biases the anchor upward by a fraction
//                               of a unit). Observed in production on
//                               2026-09-11: basketball free throw, clip
//                               e93f1e53-6103-4083-8fb4-64b1270f8587, raw
//                               kneeAngle f100 159.19 / f101 158.95 /
//                               f102 156.71 (dip), setup returned 102.
//   sharp V at the anchor    -> broken by FULL-SERIES smoothing (a symmetric
//                               window genuinely flattens a sharp extremum, so
//                               the anchor's smoothed value is not extreme).
//                               This is the free-throw-woman-right regression
//                               that keyEventsSmoothingBoundary.test.ts guards,
//                               and the reason the obvious "smooth the full
//                               series, slice only the search" fix is rejected
//                               (docs/handoffs/2026-09-11-*.patch).
//
// Both mechanisms are covered below so neither windowing choice can be
// reintroduced without a test failing.
// ---------------------------------------------------------------------------

/** Rising ramp, a true local max at 12, a shallow notch at 13-15, recovery at
 * 16-17, then a cliff into the anchor at 19. The notch sits ~5 frames before
 * the anchor, which is exactly where the truncated window's edge falls: the
 * anchor's one-sided 5-frame window excludes the notch while its neighbour's
 * 6-frame window includes it, so smoothed(19) comes out 0.002 ABOVE
 * smoothed(18) even though the raw signal falls by 2.24 between them. */
const PLATEAU_INTO_ANCHOR = [
  140, 142, 144, 146, 148, 150, 152, 154, 156, 158,
  159.0, 159.1, 159.19, 158.6, 158.2, 158.0, 158.4, 159.0, 158.95, 156.71,
];

function mapOf(vals: number[]): Map<number, number> {
  return new Map(vals.map((v, i) => [i, v]));
}

function forwardMax(vals: number[], anchor: number): number {
  const idxs = vals.map((_, i) => i);
  const signalMap = mapOf(vals);
  return STRATEGIES.nearest_local_extremum_forward!({
    features: [], idxs, signalMap, signalOf: (i) => signalMap.get(i)!, fps: 30,
    params: { signal: 's', from: 'anchor', extremum: 'max' }, resolved: { anchor },
  });
}

describe('anchor collapse - plateau into the anchor', () => {
  it('backward walk does not return the anchor when a one-sided window inverts the first comparison', () => {
    const vals = PLATEAU_INTO_ANCHOR;
    const idxs = vals.map((_, i) => i);
    expect(nearestLocalMaxBackward(mapOf(vals), idxs, 19)).not.toBe(19);
  });

  it('forward walk does not return the anchor on the mirrored series', () => {
    // Time-reversed, with six lead-in frames so the anchor is not also the
    // true start of the series - the truncation is what must create the
    // boundary, not the end of the clip. Golf resolves top, impact and
    // finish through this walk, so the mirror bug would misplace three of
    // its four phases, not one.
    const mirrored = [130, 132, 134, 136, 138, 139, ...[...PLATEAU_INTO_ANCHOR].reverse()];
    expect(forwardMax(mirrored, 6)).not.toBe(6);
  });
});

describe('anchor collapse - sharp V at the anchor', () => {
  // The opposite mechanism. These pass under the truncated smoothing the
  // walks use today and FAIL under full-series smoothing; they exist so that
  // the rejected "smooth the full series" fix cannot be reintroduced, and so
  // that adding reversal tolerance did not quietly weaken the woman-right
  // protection. keyEventsSmoothingBoundary.test.ts covers the same shape
  // end-to-end through detectPhases and on real captured landmarks.
  const SHARP_V_AT_ANCHOR = [
    0.50, 0.50, 0.49, 0.48, 0.47, 0.46, 0.45, 0.44, 0.44, 0.45,
    0.47, 0.49, 0.51, 0.52, 0.52, 0.51,
    0.48, 0.44, 0.39, 0.33, 0.27, 0.21, 0.16, 0.11, 0.07, 0.04,
    0.02, 0.01,
    0.06, 0.14, 0.25, 0.38, 0.50, 0.56,
  ];

  it('backward walk does not return the anchor sitting on a sharp minimum', () => {
    const idxs = SHARP_V_AT_ANCHOR.map((_, i) => i);
    expect(nearestLocalMaxBackward(mapOf(SHARP_V_AT_ANCHOR), idxs, 27)).not.toBe(27);
  });

  it('forward walk does not return the anchor on the mirrored sharp minimum', () => {
    const mirrored = [...SHARP_V_AT_ANCHOR].reverse();
    const anchor = mirrored.length - 1 - 27;
    expect(forwardMax(mirrored, anchor)).not.toBe(anchor);
  });
});
