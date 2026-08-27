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
 * Walk backward from startFrame; stop at the FIRST frame where the smoothed
 * value stops increasing further back - i.e. the nearest local max. Never
 * re-extends past a confirmed reversal, even if a more extreme value exists
 * further back.
 *
 * This is the validated fix for two approaches that look reasonable and are
 * both wrong (see docs/PIPELINE.md §6.1-6.2):
 *   - "argmax over a fixed window before the next known event" latches onto
 *     an unrelated dribble bounce if one falls inside the window.
 *   - "walk backward tracking a running best, break once prominence exceeded"
 *     can re-extend past a small dip onto an even more extreme, unrelated
 *     peak further back, because the check only ever triggers a break, never
 *     commits to a peak once descent has begun.
 * Smoothing + strict first-reversal stop avoids both failure modes.
 *
 * Smoothing is deliberately computed only over frames up to and including
 * startFrame, not the full series (regression: real-clip-free-throw-woman-right,
 * where startFrame = release lands exactly on a sharp V-shaped minimum in raw
 * wristY). A centered window evaluated AT that minimum blends in the post-release
 * rebound frames just after it, which can make smoothed(release) come out HIGHER
 * (less extreme) than smoothed(release - 1) even though raw release is the true
 * minimum. That inversion fails the walk's very first comparison and collapses
 * dip onto release before a single backward step is taken. Clipping the window
 * at startFrame is exactly how `smooth` already treats the true start/end of the
 * whole series - startFrame is the right edge of what this particular search is
 * allowed to see.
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
  for (let j = searchIdxs.length - 2; j >= 0; j--) {
    const i = searchIdxs[j];
    const iNext = searchIdxs[j + 1];
    if (smoothed.get(i)! >= smoothed.get(iNext)!) {
      bestIdx = i;
    } else {
      break;
    }
  }
  return bestIdx;
}

export interface StrategyArgs {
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
    return nearestLocalExtremumForward(
      signalMap,
      idxs,
      anchorFrame('nearest_local_extremum_forward', args),
      params.extremum === 'min',
      windowFrom(params),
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
    return initialPlateau(signalMap, idxs, tol, windowFrom(params));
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
};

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
 * Supports both `min` and `max`, unlike `nearest_local_extremum_back`, which
 * delegates to a maximum-only helper and tells a skill to negate its signal
 * instead. Written directly here, so golf needs no inverted frame signal:
 * its `top`/`finish` are maxima of hand height (up-positive) and its `impact`
 * is a minimum, all read off one declared signal.
 *
 * Golf uses it three times. Measured on five real down-the-line clips, the
 * resulting address -> top -> impact -> finish chain lands within 3 frames of
 * ground truth on four clips and 9 on the slow-motion one.
 */
function nearestLocalExtremumForward(
  values: Map<number, number>,
  idxs: number[],
  startFrame: number,
  wantMin: boolean,
  window: number,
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
  for (let j = 1; j < searchIdxs.length; j++) {
    const i = searchIdxs[j]!;
    const iPrev = searchIdxs[j - 1]!;
    const a = smoothed.get(i)!;
    const b = smoothed.get(iPrev)!;
    if (wantMin ? a <= b : a >= b) {
      bestIdx = i;
    } else {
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
 */
function initialPlateau(
  values: Map<number, number>,
  idxs: number[],
  toleranceFraction: number,
  window: number,
): number {
  const smoothed = smooth(values, idxs, window);
  const all = idxs.map((i) => smoothed.get(i)!);
  const range = Math.max(...all) - Math.min(...all);
  if (range === 0) return idxs[idxs.length - 1]!;
  const start = smoothed.get(idxs[0]!)!;
  const tol = toleranceFraction * range;
  let best = idxs[0]!;
  for (const i of idxs) {
    if (Math.abs(smoothed.get(i)! - start) <= tol) best = i;
    else break;
  }
  return best;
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
