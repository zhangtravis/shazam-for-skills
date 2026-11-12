/**
 * Phase strategies - the fixed library a skill's `phases[]` selects from - and
 * the smoothing / reversal-search helpers they run on.
 *
 * SMOOTHING_WINDOW, `smooth` and `nearestLocalMaxBackward` were MOVED here
 * from keyEvents.ts (its lines 3-89 before this commit), unchanged. Their
 * comments record debugging that is recorded nowhere else in the repo, so the
 * reasoning travels with the code rather than being summarised or rewritten.
 *
 * strategies.ts must not import from keyEvents.ts: keyEvents.ts imports this
 * module, and a cycle between the two is exactly what moving the helper here
 * (rather than importing it out of keyEvents.ts) exists to avoid.
 */
import type { FrameFeatures } from './types';
import type { ObjectTracks } from './tracks';
import { detectSwing, type SwingEvents } from './swing';
import { detectStroke, type StrokeContact, type StrokeDirection, type StrokeEvents } from './stroke';
import { detectShotLoad, type ShotLoad } from './shot';

/**
 * Width of the moving average applied before any reversal search, in frames
 * (~0.38s at the ~24fps these clips run at).
 *
 * Sized from the two timescales it has to separate, NOT tuned to taste:
 *   - pose-estimation jitter is 1-2 deg of knee angle over 1-3 frames;
 *   - a real phase transition is 10-40 deg over 10-20 frames.
 * A window between those survives the second and erases the first.
 *
 * 5 was too narrow and caused #41: on real-clip-free-throw-right2 the shooter
 * holds a stance for ~20 frames, so kneeAngle is a flat noisy plateau, and a
 * 1.0 deg jitter at frame 25 survived smoothing as a "local max". The backward
 * walk committed to it immediately and setup collapsed onto dip, reading
 * elbowAngle at 158.6 deg instead of ~118 deg.
 *
 * Crucially, no *magnitude* threshold can fix that case: the CORRECT setup on
 * free-throw-right is itself only a 1.6 deg bump on its plateau, while the
 * WRONG one on right2 is a 1.0 deg bump. The two are not separable by
 * prominence - only by smoothing the plateau flat first.
 *
 * Measured elbowAngle SD across the three side-view fixtures, by window:
 * 5 -> 33.1 (broken), 7 -> 11.0, 9 -> 11.2, 11 -> 12.1, 15 -> 31.4 (the real
 * motion is smoothed away too). 9 is chosen over 7's marginally lower SD
 * because it sits mid-plateau rather than one step from the cliff at 5.
 */
const SMOOTHING_WINDOW = 9;

/**
 * Golf declares 25. `SMOOTHING_WINDOW`'s own comment sizes 9 from the two
 * timescales it must separate for a free throw at ~24fps; a golf swing is a
 * different motion at a different frame rate, and 9 mislocates its phases on
 * 3 of 4 measured clips. Sweep on the real down-the-line clips: 9 -> 1/4
 * correct, 13 -> 1/4, 17 -> 3/4, 21/25/31/41 -> 4/4. 25 sits mid-plateau
 * rather than one step from the cliff at 17 - the same reasoning that chose
 * 9 over 7 for basketball.
 *
 * Sanity check that this scales with the motion rather than being tuned to
 * taste: 9 frames at 24fps is ~22% of a ~1.7s free throw; 25 at 30fps is
 * ~19% of a ~4.3s swing.
 */
function windowFrom(params: Record<string, string | number>): number {
  const w = params.window;
  if (w === undefined) return SMOOTHING_WINDOW;
  if (typeof w !== 'number' || !Number.isInteger(w) || w < 1) {
    throw new Error(`phase strategy: "window" must be a positive integer, got ${JSON.stringify(w)}`);
  }
  return w;
}

/**
 * How many CONSECUTIVE non-improving steps an anchor-relative walk tolerates
 * before it accepts that the signal has really reversed.
 *
 * 0 (stop at the first non-improving step) was the original behaviour and is
 * what produced the anchor-collapse defect of 2026-09-11: a phase reported at
 * exactly the frame it was anchored on, because the walk's very first
 * comparison - the only one involving the anchor - failed. See
 * `nearestLocalMaxBackward` below for why that one comparison is structurally
 * fragile and why no choice of smoothing window fixes it.
 *
 * 1 is chosen from the fixtures, not from taste. Swept k in 0..5 over all
 * eleven real clips (nine basketball through dip/setup, two golf through
 * top/impact/finish), 2026-09-11:
 *
 *   k=0  baseline
 *   k=1  every phase on every clip unchanged
 *   k=2  free-throw-right setup 78 -> 65
 *   k=3  free-throw-back dip 76 -> 70, setup 76 -> 55; woman-left setup 79 -> 41
 *   k=4  woman-left dip 79 -> 58; woman-left2 dip 50 -> 32, setup 50 -> 21;
 *        woman-top-right setup 26 -> 0; golf-slowmo finish 446 -> 517
 *   k=5  same as k=4
 *
 * So 1 is the largest tolerance that provably changes nothing on real data,
 * and the defect it has to defeat is a ONE-frame boundary artifact by
 * construction: only the anchor's smoothed value carries the full one-sided
 * window bias, so only the one comparison against it is inverted. 2 already
 * starts walking through real shallow reversals, which is the failure mode
 * docs/PIPELINE.md §6.2 rejects; 4 is `SMOOTHING_WINDOW`'s half-width, at
 * which point the tolerance spans the smoother itself and a reversal shorter
 * than the window can no longer stop the walk at all.
 *
 * This does NOT reintroduce §6.2's "track a running best" failure. That one is
 * unbounded: it can re-extend across an arbitrarily wide dip onto an unrelated
 * peak. This re-extends across at most one frame, and a real phase transition
 * is 10-40 units over 10-20 frames - an order of magnitude wider than the
 * tolerance, so it still stops the walk.
 */
const REVERSAL_TOLERANCE_FRAMES = 1;

/** Light moving average - removes single-frame jitter without erasing the
 * real multi-frame shape of the motion. */
function smooth(values: Map<number, number>, idxs: number[], window = SMOOTHING_WINDOW): Map<number, number> {
  const out = new Map<number, number>();
  const n = idxs.length;
  const half = Math.floor(window / 2);
  for (let pos = 0; pos < n; pos++) {
    const lo = Math.max(0, pos - half);
    const hi = Math.min(n, pos + half + 1);
    let sum = 0;
    for (let k = lo; k < hi; k++) sum += values.get(idxs[k])!;
    out.set(idxs[pos], sum / (hi - lo));
  }
  return out;
}

/**
 * Walk backward from startFrame; stop once the smoothed value has stopped
 * increasing further back for `REVERSAL_TOLERANCE_FRAMES + 1` consecutive
 * frames - i.e. the nearest local max. Never re-extends past a CONFIRMED
 * reversal, even if a more extreme value exists further back.
 *
 * This is the validated fix for two approaches that look reasonable and are
 * both wrong (see docs/PIPELINE.md §6.1-6.2):
 *   - "argmax over a fixed window before the next known event" latches onto
 *     an unrelated dribble bounce if one falls inside the window.
 *   - "walk backward tracking a running best, break once prominence exceeded"
 *     can re-extend past a small dip onto an even more extreme, unrelated
 *     peak further back, because the check only ever triggers a break, never
 *     commits to a peak once descent has begun.
 * Smoothing + a reversal stop avoids both failure modes.
 *
 * --- Two failure modes live here, not one. Both are real. ---
 *
 * The walk's FIRST comparison is structurally the fragile one: it is the only
 * comparison involving the anchor, and the anchor's smoothed value can never
 * have the same window shape as its neighbour's. Whatever series `smooth` is
 * handed, the anchor sits at one of its edges. If that single comparison is
 * inverted, a walk that stops on the first non-improving step returns the
 * anchor UNCHANGED - silently, as a plausible frame index rather than an
 * error - and the phase collapses onto the phase it was located from.
 *
 * Two different clip shapes invert it, under OPPOSITE windowing choices:
 *
 * 1. SHARP V AT THE ANCHOR - broken by full-series smoothing.
 *    real-clip-free-throw-woman-right: startFrame = release lands exactly on a
 *    sharp V-shaped minimum in raw wristY. A centered window evaluated AT that
 *    minimum blends in the post-release rebound frames just after it, making
 *    smoothed(release) come out HIGHER (less extreme) than
 *    smoothed(release - 1) even though raw release is the true minimum. Before
 *    truncation was introduced this produced setup = dip = release = 88.
 *
 * 2. PLATEAU INTO THE ANCHOR - broken by truncated smoothing.
 *    Observed in production 2026-09-11 on basketball free throw, clip
 *    e93f1e53-6103-4083-8fb4-64b1270f8587, extraction
 *    547d2ddb-9af0-492c-9d89-8b1d529b6ea5: key_frames came back
 *    {"dip":102,"setup":102,...}. Raw kneeAngle walking back from dip at 102
 *    was f100 159.19 (the true local max, where setup belongs), f101 158.95,
 *    f102 156.71. On RAW values the walk steps 102 -> 101 -> 100 and stops
 *    correctly; the anchor's one-sided window lifts smoothed(102) marginally
 *    above smoothed(101) - a fraction of a degree - the first comparison
 *    fails, and setup returns 102.
 *
 * Smoothing is therefore still computed only over frames up to and including
 * startFrame, and that truncation is still load-bearing for mechanism 1:
 * clipping at startFrame is exactly how `smooth` already treats the true
 * start/end of the whole series, and startFrame is the right edge of what
 * this particular search is allowed to see. Do NOT "fix" mechanism 2 by
 * smoothing the full `idxs` and slicing only the search - that was tried on
 * 2026-09-11, it reintroduces mechanism 1, and the attempt is kept with its
 * failing output at docs/handoffs/2026-09-11-failed-full-series-smoothing.patch.
 *
 * Nor does the reversal tolerance below make the truncation redundant - that
 * was the obvious follow-up question and it was measured, not assumed. Full-
 * series smoothing WITH `REVERSAL_TOLERANCE_FRAMES = 1` still fails all three
 * mechanism-1 guards (both "anchor collapse - sharp V at the anchor" cases and
 * keyEventsSmoothingBoundary's synthetic case). Tolerating one bad step is not
 * enough there because a symmetric window does not merely nudge a sharp
 * extremum, it flattens it across the window's whole half-width, so the
 * inversion runs for several consecutive frames rather than one. The two
 * mechanisms need the two different defences; neither replaces the other.
 *
 * Any pure windowing choice only selects WHICH clip shape gets misplaced. The
 * fix is `REVERSAL_TOLERANCE_FRAMES`: the walk survives a single
 * non-improving step in either direction, so neither a one-sided window's
 * fractional bias nor a flattened sharp extremum can end it before it has
 * taken a step, while a real sustained reversal - 10-20 frames wide - still
 * does. Both mechanisms are pinned by tests in strategies.test.ts
 * ("anchor collapse - ...") plus keyEventsSmoothingBoundary.test.ts.
 *
 * A tolerated step is NEVER itself returned: `bestIdx` only moves on an
 * improving step. So the walk can step OVER a one-frame wobble and carry on to
 * whatever real shape lies beyond it, but it can never come to rest on the
 * wobble - the answer is always a frame the signal actually climbed to.
 */
export function nearestLocalMaxBackward(
  values: Map<number, number>,
  idxs: number[],
  startFrame: number,
  window = SMOOTHING_WINDOW,
): number {
  const pos = idxs.indexOf(startFrame);
  const searchIdxs = idxs.slice(0, pos + 1);
  const smoothed = smooth(values, searchIdxs, window);
  let bestIdx = startFrame;
  let nonImprovingRun = 0;
  for (let j = searchIdxs.length - 2; j >= 0; j--) {
    const i = searchIdxs[j];
    const iNext = searchIdxs[j + 1];
    if (smoothed.get(i)! >= smoothed.get(iNext)!) {
      bestIdx = i;
      nonImprovingRun = 0;
    } else if (++nonImprovingRun > REVERSAL_TOLERANCE_FRAMES) {
      break;
    }
  }
  return bestIdx;
}

export interface StrategyArgs {
  /** Object tracks (ball, racket, ...) by name. Each array is indexed by
   *  frameIdx and has the same length as `features`; an entry is `null` where
   *  nothing confident was seen. Strategies that read it must reject a length
   *  mismatch rather than index a misaligned series. */
  objects?: ObjectTracks;
  /** The whole feature series. None of the three strategies below reads it -
   *  they all work off a single declared signal - but a strategy that needed
   *  two signals at once would, so it is part of the interface. */
  features: (FrameFeatures | null)[];
  idxs: number[];                       // indices of frames with detected landmarks
  signalMap: Map<number, number>;       // frame index -> declared signal value
  signalOf: (i: number) => number;      // convenience accessor over signalMap
  fps: number;
  params: Record<string, string | number>;
  resolved: Record<string, number>;     // phases already located, for "from" params
}

export type StrategyFn = (args: StrategyArgs) => number;

/** Direction of a `params.extremum` declaration. Anything other than the two
 * real directions throws instead of defaulting: a skill file typo like
 * "minimum" or "lowest" would otherwise silently pick a direction, and a phase
 * located at the wrong end of a signal looks like a plausible number rather
 * than an error. */
function comparatorFor(strategy: string, extremum: string | number | undefined): (a: number, b: number) => boolean {
  if (extremum === 'min') return (a, b) => a < b;
  if (extremum === 'max') return (a, b) => a > b;
  throw new Error(
    `phase strategy "${strategy}" got extremum ${JSON.stringify(extremum)} - only "min" and "max" ` +
      'exist (pipeline/src/strategies.ts). Declaring anything else would pick a direction by accident.',
  );
}

/** The frame of the phase named by `params.from`. Throws if that phase has not
 * been located yet: `phases[]` is in RESOLUTION order precisely so an anchor
 * exists by the time it is read, and a forward reference would otherwise read
 * `undefined` and produce a NaN frame index that survives all the way into a
 * metric. */
function anchorFrame(strategy: string, { params, resolved }: StrategyArgs): number {
  const from = String(params.from);
  const frame = resolved[from];
  if (frame === undefined) {
    throw new Error(
      `phase strategy "${strategy}" anchors on phase "${from}" (params.from), which has not been ` +
        'located yet. phases[] is in resolution order, so declare it earlier. Located so far: ' +
        `${Object.keys(resolved).join(', ') || '(none)'}`,
    );
  }
  return frame;
}

/**
 * The fixed library a skill's `phases[]` selects from. Each entry is the
 * corresponding block of the old `detectPhases`, moved rather than rewritten -
 * basketball's frame indices (and therefore every metric sampled at them) are
 * byte-identical only if these stay the same code path.
 *
 * Three strategies, not the four issue #11 guessed at before anyone read the
 * implementation: what detectPhases does is a global extremum, a backward
 * local-extremum search from an anchor, and a fixed time offset. A
 * `threshold_crossing` is not here because no skill declares one and there
 * would be nothing to validate it against - the same reasoning laterality.ts
 * applies to its unimplemented models.
 *
 * The narrative for WHY basketball's phases are shaped this way (false peaks,
 * setup === dip, the #41 caveat) stays in keyEvents.ts's `detectPhases` doc.
 */
export const STRATEGIES: Record<string, StrategyFn> = {
  ball_contact: ballContact,
  /**
   * The single global extremum of the declared signal over the whole clip.
   *
   * Basketball declares `extremum: "min"` on wristY: image y is 0 at the TOP
   * of the frame, so the MINIMUM y is the highest hands. Do not "correct" it
   * to a max.
   *
   * Moved from keyEvents.ts's release block:
   *     let releaseFrame = idxs[0];
   *     for (const i of idxs) {
   *       if (wristY.get(i)! < wristY.get(releaseFrame)!) releaseFrame = i;
   *     }
   * Same seed (the first detected frame) and same STRICT comparison, so a tie
   * still keeps the earliest frame.
   */
  global_extremum: ({ signalOf, idxs, params }) => {
    const isMoreExtreme = comparatorFor('global_extremum', params.extremum);
    let best = idxs[0]!;
    for (const i of idxs) if (isMoreExtreme(signalOf(i), signalOf(best))) best = i;
    return best;
  },

  /**
   * Walk backward from an already-located anchor to the nearest local max of
   * the declared signal. Basketball uses it twice: dip from release on wristY,
   * setup from dip on kneeAngle.
   *
   * Delegates to `nearestLocalMaxBackward` above - its clipped-smoothing and
   * first-reversal-stop reasoning is the part that must never be rewritten.
   *
   * R4: that helper searches for a local MAXIMUM and nothing else. A skill
   * declaring `extremum: "min"` is refused rather than quietly given a max
   * search, matching how laterality.ts:295 refuses a declared-but-unimplemented
   * laterality model.
   */
  nearest_local_extremum_back: (args) => {
    const { signalMap, idxs, params } = args;
    if (params.extremum !== 'max') {
      throw new Error(
        'phase strategy "nearest_local_extremum_back" only supports extremum "max", but a skill ' +
          `declared ${JSON.stringify(params.extremum)}. It delegates to nearestLocalMaxBackward ` +
          '(pipeline/src/strategies.ts), which searches backward for a local MAXIMUM only, so ' +
          'accepting this would locate a phase the skill did not ask for. Negate the signal in ' +
          'frameSignals[] if you need a minimum.',
      );
    }
    return nearestLocalMaxBackward(signalMap, idxs, anchorFrame('nearest_local_extremum_back', args), windowFrom(params));
  },

  /**
   * Walk forward from an already-located anchor to the nearest local
   * extremum of the declared signal. Golf uses it three times: top and
   * finish (maxima of hand height, up-positive) and impact (a minimum), all from one
   * declared signal - see `nearestLocalExtremumForward` above for why no
   * inverted signal is needed here, unlike the backward strategy.
   *
   * R4 (same reasoning as `nearest_local_extremum_back` above): a skill
   * declaring anything other than "min" or "max" is refused rather than
   * quietly given a direction it did not ask for.
   */
  nearest_local_extremum_forward: (args) => {
    const { signalMap, idxs, params } = args;
    if (params.extremum !== 'min' && params.extremum !== 'max') {
      throw new Error(
        'phase strategy "nearest_local_extremum_forward" requires extremum "min" or "max", but a skill declared ' +
          `${JSON.stringify(params.extremum)}.`,
      );
    }
    const rawLag = params.lagFrames;
    if (rawLag !== undefined && (typeof rawLag !== 'number' || !(rawLag >= 1))) {
      throw new Error(
        `phase strategy "nearest_local_extremum_forward": "lagFrames" must be a number >= 1, got ${JSON.stringify(rawLag)}`,
      );
    }
    return nearestLocalExtremumForward(
      signalMap,
      idxs,
      anchorFrame('nearest_local_extremum_forward', args),
      params.extremum === 'min',
      windowFrom(params),
      rawLag as number | undefined,
    );
  },

  /**
   * The last frame of the clip's initial still period, identified by SHAPE
   * and POSITION rather than an anchor or a global extremum. Golf uses it for
   * `address`: hand height (up-positive, `wristCenterHeightImage` in
   * measurements.ts) has two maxima (top, finish) and two minima
   * (address, impact), and which member of each pair is more extreme is not
   * stable across golfers - measured across five real down-the-line clips,
   * top and finish are separated by as little as 0.014 normalized units and
   * invert outright on one clip. Any anchor that compares two extrema's
   * magnitudes is therefore a coin flip. Every clip in the set instead opens
   * with the player addressing the ball, so the still period at the very
   * start of the clip is a reliable anchor - found by shape (flat) and
   * position (first), not by magnitude.
   *
   * Unlike every other strategy here, this one takes no `from:` anchor: it
   * starts at the clip's first detected frame by definition.
   *
   * `tolerance` is a FRACTION of the smoothed signal's full range, not an
   * absolute value, so the same declared number works regardless of camera
   * distance or units. Defaults to 0.06. Declaring a value outside the open
   * interval (0, 1) throws rather than silently clamping - same reasoning as
   * `comparatorFor` above: a typo should not silently pick a threshold.
   */
  initial_plateau: ({ signalMap, idxs, params }) => {
    const raw = params.tolerance;
    const tol = raw === undefined ? 0.06 : raw;
    if (typeof tol !== 'number' || !(tol > 0) || !(tol < 1)) {
      throw new Error(
        `phase strategy "initial_plateau": "tolerance" must be a number strictly between 0 and 1, ` +
          `got ${JSON.stringify(raw)}`,
      );
    }
    const rawMinLength = params.minLengthFrames;
    const minLengthFrames = rawMinLength === undefined ? 1 : rawMinLength;
    if (typeof minLengthFrames !== 'number' || !Number.isInteger(minLengthFrames) || minLengthFrames < 1) {
      throw new Error(
        `phase strategy "initial_plateau": "minLengthFrames" must be a positive integer, got ${JSON.stringify(rawMinLength)}`,
      );
    }
    const rawLag = params.lagFrames;
    const lagFrames = rawLag === undefined ? Infinity : rawLag;
    if (typeof lagFrames !== 'number' || !(lagFrames >= 1)) {
      throw new Error(
        `phase strategy "initial_plateau": "lagFrames" must be a number >= 1, got ${JSON.stringify(rawLag)}`,
      );
    }
    const rawMaxFallbackFraction = params.maxFallbackFraction;
    const maxFallbackFraction = rawMaxFallbackFraction === undefined ? 1 : rawMaxFallbackFraction;
    if (typeof maxFallbackFraction !== 'number' || !(maxFallbackFraction > 0) || !(maxFallbackFraction <= 1)) {
      throw new Error(
        `phase strategy "initial_plateau": "maxFallbackFraction" must be a number in (0, 1], got ${JSON.stringify(rawMaxFallbackFraction)}`,
      );
    }
    return initialPlateau(signalMap, idxs, tol, windowFrom(params), minLengthFrames, lagFrames, maxFallbackFraction);
  },

  /**
   * The global extremum of the declared signal, restricted to frames from an
   * already-located anchor phase onward - never the whole clip, unlike
   * `global_extremum`. Added for tennis (issue #22): a one-handed backhand's
   * ready stance often already holds the racket with some arm extension
   * (unlike a forehand's close-to-body ready position), so an unrestricted
   * global search for the most-extended frame can land on an early setup
   * wobble instead of the true contact that comes later. Measured on
   * real-clip-tennis-backhand-federer-a: `armExtension`'s unrestricted max is
   * at frame 10, inside the ready window, 60+ frames before the visually
   * confirmed contact. Restricting the search to start at `backswingTop`
   * rules this out by construction - contact cannot precede the backswing
   * that leads into it.
   *
   * Deliberately a search, not a walk: unlike `nearest_local_extremum_*`,
   * this does not stop at the first reversal, because the failure mode here
   * is the opposite one - an early spurious extremum, not an unrelated
   * distant one. The whole remaining clip is searched, same as
   * `global_extremum`, just with an earlier start.
   *
   * Smooths the signal first (same `smooth()`/`windowFrom` every other
   * strategy here uses), unlike an earlier version of this function which
   * searched the raw signal directly - fine for `armExtension` (a spatial
   * distance, already fairly smooth frame to frame) but wrong for a
   * velocity-style signal like `wristSpeed` (added for one-handed backhand's
   * contact, see measurements.ts): differencing two frames' positions
   * amplifies landmark jitter, so the RAW signal has single-frame spikes
   * throughout the whole clip - including during quiet, non-swing moments -
   * that can exceed the genuine swing peak. Measured on
   * real-clip-tennis-backhand-federer-courtlevel: raw wristSpeed's global
   * max after backswingTop was a one-frame glitch during an unrelated
   * recovery step, nowhere near the visually-confirmed contact; smoothed,
   * the same search lands within a couple of frames of it. Smoothing an
   * already-smooth signal like armExtension changes nothing material - this
   * is strictly a robustness improvement, not a per-skill special case.
   *
   * `maxFrameFraction` (optional, unbounded by default - exact prior
   * behaviour) caps how far past the anchor the search looks, as a fraction
   * of the frames remaining in the clip after the anchor - NOT a real-world
   * time bound. Added for golf's `top`: on real organic swings, hand
   * height's true global max after `address` is sometimes the FOLLOW-
   * THROUGH/finish, not the top of backswing - a high, extended finish can
   * out-reach a more compact backswing. Measured on real clips dropped into
   * scripts/harvest-inbox/golf/: the unbounded search's chosen frame fell
   * 69-78% through the clip on several of them, far later than a backswing
   * should land. A REAL-TIME bound (seconds * fps) was tried first and
   * rejected: golf's own reference fixtures mix real-time and slow-motion
   * capture (`real-clip-golf-dtl-rory.json` vs `-slowmo.json`), and a
   * slow-motion clip's true backswing spans far more frames for the same
   * real motion - 1.5 seconds' worth of frames cut the slow-motion
   * fixture's search off at frame 129, nowhere near its real top at 263.
   * A bound proportional to the clip's OWN remaining length doesn't carry
   * that assumption: verified against both fixtures (0.35-0.45 all land
   * within tolerance of the hand-read ground truth on both) and all 12 real
   * clips.
   */
  global_extremum_after: (args) => {
    const { signalMap, idxs, params } = args;
    const isMoreExtreme = comparatorFor('global_extremum_after', params.extremum);
    const start = anchorFrame('global_extremum_after', args);
    const pos = idxs.indexOf(start);
    let searchIdxs = pos === -1 ? idxs : idxs.slice(pos);
    if (params.maxFrameFraction !== undefined) {
      const maxFrameFraction = Number(params.maxFrameFraction);
      const lastIdx = idxs[idxs.length - 1]!;
      const cutoff = start + Math.round(maxFrameFraction * (lastIdx - start));
      searchIdxs = searchIdxs.filter((i) => i <= cutoff);
    }
    const smoothed = smooth(signalMap, searchIdxs, windowFrom(params));
    let best = searchIdxs[0]!;
    for (const i of searchIdxs) if (isMoreExtreme(smoothed.get(i)!, smoothed.get(best)!)) best = i;
    return best;
  },

  /**
   * A fixed time offset after an anchor phase, clamped to the last detected
   * frame. The only strategy that is time-based rather than shape-based, so
   * the only one sensitive to playback rate.
   *
   * Moved from keyEvents.ts's followThrough block:
   *     const lastIdx = idxs[idxs.length - 1];
   *     const followThroughFrame = Math.min(releaseFrame + Math.round(0.3 * fps), lastIdx);
   * `0.3` and `release` are now the declared params; the Math.round and the
   * clamp are unchanged, so a clip whose release lands on the final frame
   * still gets followThrough === release rather than an index past the end.
   */
  fixed_offset_after: (args) => {
    const { idxs, fps, params } = args;
    return Math.min(
      anchorFrame('fixed_offset_after', args) + Math.round(Number(params.seconds) * fps),
      idxs[idxs.length - 1]!,
    );
  },

  /**
   * The four key events of one club/bat swing - see swing.ts for how and why.
   * Each needs three declared frame signals: `signal` (hand height, up-
   * positive), `x` (hand x) and `scale` (torso length). The four share one
   * `detectSwing` pass per feature series, so they agree with each other by
   * construction and need no `from` - declaration order doesn't matter.
   */
  swing_address: (args) => swingEventFrame('swing_address', 'address', args),
  swing_top: (args) => swingEventFrame('swing_top', 'top', args),
  swing_impact: (args) => swingEventFrame('swing_impact', 'impact', args),
  swing_finish: (args) => swingEventFrame('swing_finish', 'finish', args),

  /**
   * The four key events of one racket stroke - see stroke.ts for how and
   * why. Each needs five declared frame signals (`height`, `x`, `along`,
   * `bodyJump`, `visibility`) and a `direction`
   * ("toward_racket_side" for a one-handed backhand, "across_body" for a
   * forehand), and the contact posture: `contactSignal` ("height" or
   * "along") and `contactAt`. Like the swing_* strategies, all four share one pass.
   */
  stroke_ready_v2: (args) => strokeEventFrame('stroke_ready_v2', 'ready', args),
  stroke_backswing_top_v2: (args) => strokeEventFrame('stroke_backswing_top_v2', 'backswingTop', args),
  stroke_contact_v2: (args) => strokeEventFrame('stroke_contact_v2', 'contact', args),
  stroke_finish_v2: (args) => strokeEventFrame('stroke_finish_v2', 'finish', args),
  stroke_ready: (args) => strokeEventFrame('stroke_ready', 'ready', args),
  stroke_backswing_top: (args) => strokeEventFrame('stroke_backswing_top', 'backswingTop', args),
  stroke_contact: (args) => strokeEventFrame('stroke_contact', 'contact', args),
  stroke_finish: (args) => strokeEventFrame('stroke_finish', 'finish', args),

  /**
   * A free throw's `setup` and `dip`, located backward from the phase named
   * by `from` (release) - see shot.ts. Needs `knee` (knee angle) and
   * `wristY` (image y, down-positive) frame signals.
   */
  shot_setup: (args) => shotLoadFrame('shot_setup', 'setup', args),
  shot_dip: (args) => shotLoadFrame('shot_dip', 'dip', args),
};

const swingCache = new WeakMap<(FrameFeatures | null)[], Map<string, SwingEvents>>();

function swingEventFrame(strategy: string, event: 'address' | 'top' | 'impact' | 'finish', args: StrategyArgs): number {
  const { features, idxs, params } = args;
  const names = ['signal', 'x', 'scale'].map((key) => {
    const v = params[key];
    if (typeof v !== 'string') {
      throw new Error(`phase strategy "${strategy}": "${key}" must name a declared frame signal, got ${JSON.stringify(v)}`);
    }
    return v;
  });
  const key = names.join('|');
  let perSeries = swingCache.get(features);
  if (!perSeries) {
    perSeries = new Map();
    swingCache.set(features, perSeries);
  }
  let events = perSeries.get(key);
  if (!events) {
    const read = (name: string) => idxs.map((i) => {
      const value = features[i]?.values[name];
      if (value === undefined) {
        throw new Error(`phase strategy "${strategy}": frame signal "${name}" is not on the feature series - declare it in frameSignals[]`);
      }
      return value;
    });
    events = detectSwing({ height: read(names[0]!), x: read(names[1]!), scale: read(names[2]!), frame: idxs });
    perSeries.set(key, events);
  }
  return idxs[events[event]]!;
}

const shotCache = new WeakMap<(FrameFeatures | null)[], Map<string, ShotLoad>>();

function shotLoadFrame(strategy: string, event: 'setup' | 'dip', args: StrategyArgs): number {
  const { features, idxs, params } = args;
  const release = anchorFrame(strategy, args);
  const names = ['knee', 'wristY'].map((key) => {
    const v = params[key];
    if (typeof v !== 'string') {
      throw new Error(`phase strategy "${strategy}": "${key}" must name a declared frame signal, got ${JSON.stringify(v)}`);
    }
    return v;
  });
  const key = `${names.join('|')}|${release}`;
  let perSeries = shotCache.get(features);
  if (!perSeries) {
    perSeries = new Map();
    shotCache.set(features, perSeries);
  }
  let load = perSeries.get(key);
  if (!load) {
    const read = (name: string) => idxs.map((i) => {
      const value = features[i]?.values[name];
      if (value === undefined) {
        throw new Error(`phase strategy "${strategy}": frame signal "${name}" is not on the feature series - declare it in frameSignals[]`);
      }
      return value;
    });
    load = detectShotLoad({ knee: read(names[0]!), wristHeight: read(names[1]!).map((y) => -y) }, idxs.indexOf(release));
    perSeries.set(key, load);
  }
  return idxs[load[event]]!;
}

const STROKE_SIGNALS = ['height', 'x', 'along', 'bodyJump', 'visibility'] as const;
const strokeCache = new WeakMap<(FrameFeatures | null)[], Map<string, StrokeEvents>>();

function strokeEventFrame(strategy: string, event: 'ready' | 'backswingTop' | 'contact' | 'finish', args: StrategyArgs): number {
  const { features, idxs, params } = args;
  const direction = params.direction;
  if (direction !== 'toward_racket_side' && direction !== 'across_body') {
    throw new Error(`phase strategy "${strategy}": "direction" must be "toward_racket_side" or "across_body", got ${JSON.stringify(direction)}`);
  }
  const contactSignal = params.contactSignal;
  // Exactly one of the two: an absolute level in the cue's own units, or a
  // fraction of the cue's range across the forward swing. See StrokeContact.
  const contactAt = params.contactAt;
  const contactAtFraction = params.contactAtFraction;
  const levels = [contactAt, contactAtFraction].filter((v) => v !== undefined);
  if ((contactSignal !== 'height' && contactSignal !== 'along') || levels.length !== 1 || typeof levels[0] !== 'number') {
    throw new Error(`phase strategy "${strategy}": needs "contactSignal" ("height" or "along") and exactly one numeric "contactAt" or "contactAtFraction", got ${JSON.stringify(contactSignal)} / ${JSON.stringify(contactAt)} / ${JSON.stringify(contactAtFraction)}`);
  }
  const fixedShoulderLine = strategy.endsWith('_v2');
  const signals = fixedShoulderLine ? [...STROKE_SIGNALS, 'forward', 'shoulderYaw'] : STROKE_SIGNALS;
  const names = signals.map((key) => {
    const v = params[key];
    if (typeof v !== 'string') {
      throw new Error(`phase strategy "${strategy}": "${key}" must name a declared frame signal, got ${JSON.stringify(v)}`);
    }
    return v;
  });
  const key = `${names.join('|')}|${direction}|${contactSignal}|${contactAt}|${contactAtFraction}`;
  let perSeries = strokeCache.get(features);
  if (!perSeries) {
    perSeries = new Map();
    strokeCache.set(features, perSeries);
  }
  let events = perSeries.get(key);
  if (!events) {
    const read = (name: string) => idxs.map((i) => {
      const value = features[i]?.values[name];
      if (value === undefined) {
        throw new Error(`phase strategy "${strategy}": frame signal "${name}" is not on the feature series - declare it in frameSignals[]`);
      }
      return value;
    });
    const [height, x, along, bodyJump, visibility, forward, shoulderYaw] = names.map(read) as [number[], number[], number[], number[], number[], number[], number[]];
    // bodyJump is measured against the previous DETECTED frame; per frame, so
    // a jump across missed detections is not read as an edit.
    const perFrameJump = bodyJump.map((jump, k) => (k === 0 ? jump : jump / Math.max(1, idxs[k]! - idxs[k - 1]!)));
    events = detectStroke(
      { height, x, along, forward, shoulderYaw, bodyJump: perFrameJump, visibility },
      direction as StrokeDirection,
      { signal: contactSignal, at: contactAt, atFraction: contactAtFraction } as StrokeContact,
    );
    perSeries.set(key, events);
  }
  return idxs[events[event]]!;
}

/**
 * Walk FORWARD from an already-located anchor to the nearest local extremum
 * of the declared signal. The mirror of `nearestLocalMaxBackward`, and it
 * inherits that function's two hard-won rules: smooth first, and stop at the
 * FIRST reversal rather than tracking a running best (see
 * docs/PIPELINE.md 6.1-6.2 for the two plausible-looking alternatives that
 * are both wrong).
 *
 * Smoothing is clipped at startFrame - here the LEFT edge of the search,
 * where the backward walk clips the right - so the window never blends in
 * frames from before the anchor. Same reasoning as the backward walk's own
 * comment: startFrame is the boundary of what THIS search is allowed to see.
 *
 * It also inherits that function's anchor-collapse defect, mirrored onto this
 * walk's LEADING edge, and therefore inherits `REVERSAL_TOLERANCE_FRAMES` as
 * the fix. Read `nearestLocalMaxBackward`'s comment in full before touching
 * either loop: it records both of the clip shapes that invert the walk's first
 * comparison and why they cannot both be fixed by a choice of window. This was
 * NOT a hypothetical mirror - the time-reversed production series collapses
 * through this function too (strategies.test.ts, "anchor collapse - plateau
 * into the anchor > forward walk"). Fixing only the backward walk would have
 * left the defect live on golf, and worse there than on basketball: golf
 * resolves `top`, `impact` AND `finish` through this walk, so three of its
 * four phases ride on it, against basketball's one.
 *
 * Supports both `min` and `max`, unlike `nearest_local_extremum_back`, which
 * delegates to a maximum-only helper and tells a skill to negate its signal
 * instead. Written directly here, so golf needs no inverted frame signal:
 * its `top`/`finish` are maxima of hand height (up-positive) and its `impact`
 * is a minimum, all read off one declared signal.
 *
 * Golf uses it three times. Measured on five real down-the-line clips, the
 * resulting address -> top -> impact -> finish chain lands within 3 frames of
 * ground truth on four clips and 9 on the slow-motion one.
 *
 * `lagFrames` (optional - when absent, exact prior behaviour: consecutive-
 * frame comparison plus `REVERSAL_TOLERANCE_FRAMES`) switches the comparison
 * from "this frame vs. the previous one" to "this frame vs. `lagFrames`
 * back", the same generalization `initial_plateau` uses for the identical
 * reason (see its own doc comment): a brief, real pause right at the anchor
 * - e.g. golf's real, natural beat at the top of the backswing before the
 * downswing starts - produces a short run of consecutive non-improving
 * frames from pure landmark jitter, more than `REVERSAL_TOLERANCE_FRAMES`
 * can survive without risking walking through a genuine reversal elsewhere.
 * Comparing across a wider lag instead asks "has this moved much in the last
 * `lagFrames`", which a brief pause answers no to and a real, sustained
 * reversal answers yes to - verified against both golf's real-time and
 * slow-motion reference fixtures (lag 3-5 lands `impact` within 1-2 frames
 * of hand-read ground truth on both) before use.
 */
function nearestLocalExtremumForward(
  values: Map<number, number>,
  idxs: number[],
  startFrame: number,
  wantMin: boolean,
  window: number,
  lagFrames?: number,
): number {
  const pos = idxs.indexOf(startFrame);
  // An anchor outside idxs (e.g. a frame dropped for missed landmarks) must be
  // a no-op, matching the backward walk's behaviour (idxs.slice(0, -1 + 1) is
  // the harmless empty slice `[]`). idxs.slice(-1) is instead a NON-empty,
  // 1-element slice containing the clip's LAST frame; this walk's loop starts
  // at j=1 and bestIdx is seeded from startFrame rather than searchIdxs[0], so
  // a length-1 searchIdxs never enters the loop and the current code already
  // returns startFrame unchanged even without this guard (verified directly:
  // see task-3-report.md fix round 1). The guard is kept anyway, explicit
  // rather than accidental, so a future refactor of the loop bounds or the
  // bestIdx seed can't silently reintroduce the failure mode this describes.
  if (pos === -1) return startFrame;
  const searchIdxs = idxs.slice(pos);
  const smoothed = smooth(values, searchIdxs, window);
  let bestIdx = startFrame;
  if (lagFrames !== undefined) {
    for (let j = 1; j < searchIdxs.length; j++) {
      const i = searchIdxs[j]!;
      const iLagged = searchIdxs[Math.max(0, j - lagFrames)]!;
      const a = smoothed.get(i)!;
      const b = smoothed.get(iLagged)!;
      if (wantMin ? a <= b : a >= b) bestIdx = i;
      else break; // a real, sustained reversal over lagFrames - stop
    }
    return bestIdx;
  }
  let nonImprovingRun = 0;
  for (let j = 1; j < searchIdxs.length; j++) {
    const i = searchIdxs[j]!;
    const iPrev = searchIdxs[j - 1]!;
    const a = smoothed.get(i)!;
    const b = smoothed.get(iPrev)!;
    if (wantMin ? a <= b : a >= b) {
      bestIdx = i;
      nonImprovingRun = 0;
    } else if (++nonImprovingRun > REVERSAL_TOLERANCE_FRAMES) {
      break;
    }
  }
  return bestIdx;
}

/**
 * The last frame of the clip's initial still period - where the athlete is
 * set up and not yet moving.
 *
 * Golf needs this because it has no usable global-extremum anchor. Hand
 * height (up-positive) has two maxima (top, finish) and two minima
 * (address, impact), and which member of each pair is more extreme is not
 * stable across golfers: measured across five real down-the-line clips, top and finish are
 * separated by as little as 0.014 normalized units and invert outright on
 * one clip. Any anchor that compares two extrema's magnitudes is therefore
 * a coin flip. A plateau is identified by shape and position instead, and
 * every clip in the set - real-time and slow-motion alike - opens with the
 * player addressing the ball.
 *
 * `tolerance` is a fraction of the smoothed signal's full range, not an
 * absolute value, so it does not need retuning per camera distance.
 *
 * `minLengthFrames` (default 1, i.e. no-op - exact prior behaviour) exists
 * because that curated-clip assumption ("every clip opens already
 * addressing the ball") is false for real organic phone footage: measured
 * on real recordings dropped into `scripts/harvest-inbox/golf/`, several
 * open with a brief practice waggle - a short rise-and-return in hand
 * height BEFORE the golfer settles into the real, much longer address
 * stance. The original algorithm (extend from frame 0 while within
 * tolerance, stop at the first frame outside it) reads that waggle's own
 * brief plateau as "the" initial period and returns a frame still inside
 * it - 7 of 12 real clips checked this way collapsed `address` onto a
 * frame just 1-3 indices in, with `top` then walking forward from there
 * and finding nothing (collapsing onto the same frame too, since the real
 * backswing hasn't started yet at that point). Declaring `minLengthFrames`
 * makes a too-short candidate run get skipped rather than accepted: keep
 * scanning forward for the next stable run, and only stop once one lasts
 * at least that long. A clip whose real address hold is itself shorter than
 * `minLengthFrames` (a rushed amateur swing with barely a pause) falls back
 * to the LONGEST run actually found, not the clip's last frame outright -
 * an earlier version of this fallback did that, and on several real clips
 * shorter than the declared minimum it returned a frame deep in the
 * follow-through instead of anywhere near the real address.
 *
 * `lagFrames` (default Infinity, i.e. no-op - exact prior behaviour) changes
 * what each frame is compared against: instead of the run's fixed starting
 * value, it compares to the value `lagFrames` back (clamped to the run's own
 * start, so this can only shrink the effective window, never look outside
 * the current run). A fixed-anchor comparison cannot survive slow, genuine
 * DRIFT - not jitter, an actual gradual trend - because a long enough run
 * eventually drifts past any fixed tolerance no matter how still the golfer
 * really is. Measured on a real clip: hand height drifted 0.49 -> 0.46 over
 * 90 real, visually-still frames (natural sway while waiting), exceeding a
 * 6%-of-range tolerance well before the real swing began, so the fixed-
 * anchor version fragmented that whole plateau into short sub-runs and
 * `minLengthFrames` skipped past all of them. A short lag only cares
 * whether the signal moved much in the last `lagFrames`, which a slow
 * multi-second drift never does even though a fixed-start comparison
 * eventually flags it.
 */
/**
 * `maxFallbackFraction` (default 1.0 - no bound, exact prior behaviour):
 * caps which runs the "longest run found" FALLBACK (only reached when no run
 * meets `minLengthFrames`) is allowed to consider, as a fraction of the
 * clip's own length - a run starting past this fraction is invisible to the
 * fallback, even if it is numerically the longest.
 *
 * Found on real organic golf footage (2026-09-13/14, `scripts/harvest-inbox/
 * golf/`), after `minLengthFrames`/`lagFrames` above already shipped: on
 * IMG_9735 (128 frames), the true address plateau (frames ~0-31, visually
 * unambiguous - address:jpeg confirms a still stance) gets FRAGMENTED by
 * smoothing-window edge effects near frame 0 into runs of length 10/8/12/10 -
 * each individually short of `minLengthFrames`. Deep in the clip's erratic
 * follow-through, the same window=25 smoothing happens to average frames
 * 108-125's chaotic motion into a coincidentally flatter-looking run of
 * length 18 - shorter than the threshold too, but the LONGEST one found
 * anywhere, so the un-bounded fallback returned frame 125 (mid-swing, club
 * raised) as "address". Same mechanism confirmed on IMG_9729 (fallback
 * landed at frame 91/103 = 88% through the clip, mid-backswing) and IMG_9733
 * (frame 50/81 = 62% through, a big swing motion, when the real address is
 * at frame 8).
 *
 * The skill's own filming instructions already guarantee the fix: golf-
 * iron-swing.json's instructions require "Start the clip with the golfer
 * already addressing the ball and still" - so on a correctly-filmed clip,
 * address can ONLY legitimately be found early. A run starting well past
 * that point, however flat smoothing makes it look, cannot be it.
 *
 * 0.4 is what golf-iron-swing.json declares, chosen by sweeping {0.3, 0.4,
 * 0.5, 0.6, 0.7, 1.0} against all 12 IMG_97xx clips plus both curated golden
 * fixtures (real-clip-golf-dtl-rory, real-clip-golf-dtl-slowmo): the two
 * golden fixtures satisfy `minLengthFrames` directly and never reach the
 * fallback at all (identical result at every fraction); 8 of the 12 real
 * clips are likewise unaffected; IMG_9729/9733/9735 are fixed at both 0.3 and
 * 0.4 (verified against the actual video frames, not just the numbers) but
 * NOT at 0.5+, where the bound is already loose enough to let the same
 * artifact back in for IMG_9733. IMG_9724 (31 frames) is unchanged in
 * character at every fraction - visually it never contains a real address in
 * the first place (a data-quality gap like IMG_9732's, not fixable by tuning
 * this search). No default change: any skill not declaring this gets the
 * exact prior fallback (whichever run is longest, anywhere in the clip).
 */
function initialPlateau(
  values: Map<number, number>,
  idxs: number[],
  toleranceFraction: number,
  window: number,
  minLengthFrames: number,
  lagFrames: number,
  maxFallbackFraction: number,
): number {
  const smoothed = smooth(values, idxs, window);
  const all = idxs.map((i) => smoothed.get(i)!);
  const range = Math.max(...all) - Math.min(...all);
  if (range === 0) return idxs[idxs.length - 1]!;
  const tol = toleranceFraction * range;

  let bestEnd = idxs[0]!;
  let bestLength = 0;
  let i = 0;
  while (i < idxs.length) {
    let j = i;
    while (j + 1 < idxs.length) {
      const laggedPos = Math.max(i, j + 1 - lagFrames);
      if (Math.abs(smoothed.get(idxs[j + 1]!)! - smoothed.get(idxs[laggedPos]!)!) > tol) break;
      j++;
    }
    const runLength = j - i + 1;
    if (runLength >= minLengthFrames) return idxs[j]!;
    if (i / idxs.length <= maxFallbackFraction && runLength > bestLength) {
      bestLength = runLength;
      bestEnd = idxs[j]!;
    }
    if (j === idxs.length - 1) break;
    i = j + 1; // this run was a too-short blip - skip past it and look for the next one
  }
  return bestEnd;
}

/**
 * Contact = the first frame where the ball centre is inside the implement box
 * expanded by 25% of the box diagonal, both observations confident.
 *
 * - Upper bound is `stroke_finish_v2`, exclusive. The strict phase-order check
 *   needs contact < finish, and both tennis skills declare finish with the same
 *   stroke params, so this bound matches the finish the pipeline will resolve.
 *   The pose detector thereby bounds this one swing; later bounces and
 *   subsequent strokes can never become contact for the selected stroke.
 * - `fallback` is validated (only `stroke_contact_v2`, which also rules out
 *   recursion). It supplies the answer when tracks are absent or the ball is
 *   never confidently inside the box within the swing.
 * - Only detected-pose frames (`idxs`) are searched: a phase frame must carry
 *   features, and a frame without landmarks has none.
 * - Object tracks must be frame-aligned with `features`; a length mismatch
 *   throws instead of silently returning a plausible wrong frame.
 */
function ballContact(args: StrategyArgs): number {
  const { params, resolved, objects, idxs } = args;
  if (params.fallback !== 'stroke_contact_v2') {
    throw new Error('ball_contact: "fallback" must be "stroke_contact_v2"');
  }
  const confidence = params.minConfidence;
  if (typeof confidence !== 'number' || !Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
    throw new Error('ball_contact: "minConfidence" must be between 0 and 1');
  }
  const start = typeof params.searchFrom === 'string' ? resolved[params.searchFrom] : undefined;
  if (start === undefined) throw new Error('ball_contact: "searchFrom" must name a resolved phase');
  if (typeof params.ball !== 'string' || typeof params.implement !== 'string') {
    throw new Error('ball_contact: "ball" and "implement" must name object tracks');
  }
  const ball = objects?.[params.ball];
  const implement = objects?.[params.implement];
  for (const [name, track] of [[params.ball, ball], [params.implement, implement]] as const) {
    if (track && track.length !== args.features.length) {
      throw new Error(
        `ball_contact: object track "${name}" has ${track.length} entries but there are ` +
          `${args.features.length} feature frames; tracks must be indexed by frameIdx`,
      );
    }
  }
  if (ball && implement) {
    const finish = resolveStrategy('stroke_finish_v2')(args);
    for (const i of idxs) {
      // Contact must precede finish to preserve the strict phase-order gate.
      if (i <= start || i >= finish) continue;
      const b = ball[i];
      const r = implement[i];
      if (!b || !r || b.confidence < confidence || r.confidence < confidence) continue;
      const [x, y, width, height] = r.box;
      const padding = Math.hypot(width, height) * 0.25;
      if (b.center[0] >= x - padding && b.center[0] <= x + width + padding &&
          b.center[1] >= y - padding && b.center[1] <= y + height + padding) return i;
    }
  }
  return resolveStrategy('stroke_contact_v2')(args);
}

export function resolveStrategy(name: string): StrategyFn {
  const s = STRATEGIES[name];
  if (!s) {
    throw new Error(
      `unknown phase strategy "${name}" - declared in a skill file but not in STRATEGIES ` +
        `(pipeline/src/strategies.ts). Available: ${Object.keys(STRATEGIES).join(', ')}`,
    );
  }
  return s;
}
