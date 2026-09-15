/**
 * The loading half of a free throw - `setup` and `dip` - located backward
 * from an already-found `release`.
 *
 * The earlier chain found `dip` as the nearest wrist low point before release
 * and `setup` as the nearest knee-angle peak before that. Rendered against
 * the video on 21 real clips (9 reference fixtures, 12 distinct user
 * attempts, 2026-09-15), both landed mid-dribble on every clip where the
 * shooter bounces the ball first (right2 - issue #41 - right3, woman-top-
 * right, attempts 5453c879 and 1a603c2b: the "dip" frame shows the ball on
 * the floor), and on shooters who bend their knees as the ball rises rather
 * than with it low (e0c44e2a) `dip` sat 30 frames before the actual bend. The
 * `kneeBend` metric read at `dip` was then measuring standing legs.
 *
 * What replaces it:
 *
 * - The SHOT'S RISE: walking back from release, the wrist falls to its low
 *   point before the shot, and the rise starts at the last frame still near
 *   that low (`RISE_LOW_FRACTION`). A dribble's bounce back up ends the walk
 *   (`RISE_TOLERANCE_FRACTION`), so the rise never reaches into it.
 * - DIP is the deepest knee bend from the start of that rise to release -
 *   the frame `kneeBend` is named after. Shooters load with the ball low
 *   (woman-left3), at the chest, or while it climbs to the set point
 *   (5453c879, e0c44e2a); all bend inside that window.
 * - SETUP is the last frame the legs were still straight before that bend:
 *   the latest frame within `STRAIGHT_MARGIN_DEGREES` of the straightest
 *   knee angle in the stretch before the dip.
 * - A shooter whose knees never measurably bend (`MIN_KNEE_BEND_DEGREES`;
 *   the back-view fixture, 164-172 throughout) has no knee-defined load, so
 *   both collapse onto the start of the rise - the one loading moment the
 *   wrist still shows. setup === dip is allowed (docs/PIPELINE.md 6.4).
 *
 * Every walk is value-based (degrees, or a fraction of the clip's own wrist
 * range), so it holds at any frame rate.
 */

/** Walking back from release, the wrist walk stops once the wrist has come
 * back up this fraction of its release-height range from its lowest point -
 * a dribble or the previous shot. */
const RISE_TOLERANCE_FRACTION = 0.25;

/** The rise starts at the last frame whose wrist height is within this
 * fraction of the range above the pre-shot low. */
const RISE_LOW_FRACTION = 0.15;

/** The knee walks (to the deepest bend, and back to straight legs) stop once
 * the angle has come back this many degrees. Results are identical at 8 and
 * 14 on every clip with a real shot. */
const KNEE_TOLERANCE_DEGREES = 10;

/** "Still straight" before the bend. 6 moves setup back into the dribble on
 * right2 and right3. */
const STRAIGHT_MARGIN_DEGREES = 10;

/** Less knee bend than this, from straight to the deepest point, is not a
 * load the knee angle can place. */
const MIN_KNEE_BEND_DEGREES = 10;

/** Knee angle is averaged over this many samples each side first - frame-to-
 * frame pose jitter on the knee is 3-5 degrees. */
const KNEE_SMOOTHING_RADIUS = 2;

/** Wrist height is median-filtered over this many samples each side. */
const WRIST_MEDIAN_RADIUS = 2;

export interface ShotSamples {
  /** Knee angle, degrees (180 = straight), one entry per detected frame. */
  knee: number[];
  /** Wrist height, up-positive, any linear unit, one entry per detected frame. */
  wristHeight: number[];
}

/** Positions into the ShotSamples arrays. */
export interface ShotLoad {
  setup: number;
  dip: number;
}

function walkToExtremum(s: number[], start: number, dir: 1 | -1, wantMax: boolean, tolerance: number, limit: number): number {
  let best = start;
  for (let p = start + dir; p >= 0 && p < s.length && (dir < 0 ? p >= limit : p <= limit); p += dir) {
    if (wantMax ? s[p]! > s[best]! : s[p]! < s[best]!) best = p;
    else if (Math.abs(s[p]! - s[best]!) > tolerance) return best;
  }
  return best;
}

/** The furthest a value-based walk back from `start` reaches before breaking
 * - the start of the stretch it considered. */
function walkReach(s: number[], start: number, wantMax: boolean, tolerance: number): number {
  let best = start;
  let p = start - 1;
  for (; p >= 0; p--) {
    if (wantMax ? s[p]! > s[best]! : s[p]! < s[best]!) best = p;
    else if (Math.abs(s[p]! - s[best]!) > tolerance) break;
  }
  return p + 1;
}

export function detectShotLoad(samples: ShotSamples, release: number): ShotLoad {
  const n = samples.knee.length;
  if (release < 0 || release >= n) throw new Error(`detectShotLoad: release ${release} is outside the ${n} samples`);
  const knee = samples.knee.map((_, p) => {
    let sum = 0;
    let count = 0;
    for (let q = Math.max(0, p - KNEE_SMOOTHING_RADIUS); q <= Math.min(n - 1, p + KNEE_SMOOTHING_RADIUS); q++) {
      sum += samples.knee[q]!;
      count++;
    }
    return sum / count;
  });
  // Median, not mean: a single-frame wrist glitch (free-throw-woman-right,
  // frame 83, drops 0.27 and recovers) would otherwise end the rise walk.
  const wrist = samples.wristHeight.map((_, p) => {
    const window = samples.wristHeight.slice(Math.max(0, p - WRIST_MEDIAN_RADIUS), p + WRIST_MEDIAN_RADIUS + 1).sort((a, b) => a - b);
    return window[Math.floor(window.length / 2)]!;
  });

  let low = release;
  for (let p = 0; p < release; p++) if (wrist[p]! < wrist[low]!) low = p;
  const range = wrist[release]! - wrist[low]!;
  const riseReach = walkReach(wrist, release, false, RISE_TOLERANCE_FRACTION * range);
  let preShotLow = release;
  for (let p = riseReach; p <= release; p++) if (wrist[p]! < wrist[preShotLow]!) preShotLow = p;
  const lowLimit = wrist[preShotLow]! + RISE_LOW_FRACTION * range;
  let riseStart = preShotLow;
  for (let p = release; p >= preShotLow; p--) {
    if (wrist[p]! <= lowLimit) { riseStart = p; break; }
  }

  const dip = walkToExtremum(knee, release, -1, false, KNEE_TOLERANCE_DEGREES, riseStart);
  const straightReach = walkReach(knee, dip, true, KNEE_TOLERANCE_DEGREES);
  let straightest = -Infinity;
  for (let p = straightReach; p <= dip; p++) straightest = Math.max(straightest, knee[p]!);
  if (straightest - knee[dip]! < MIN_KNEE_BEND_DEGREES) return { setup: riseStart, dip: riseStart };

  let setup = dip;
  for (let p = dip; p >= straightReach; p--) {
    if (knee[p]! >= straightest - STRAIGHT_MARGIN_DEGREES) { setup = p; break; }
  }
  return { setup, dip };
}
