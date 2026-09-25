/**
 * Key events of ONE racket stroke (a forehand or a one-handed backhand),
 * located from the racket wrist alone. Built for tennis, where the earlier
 * per-phase chain (initial_plateau -> nearest_local_extremum_forward ->
 * global_extremum_after -> fixed_offset_after) looked right on two
 * fixtures but, rendered against the video on 31 real clips (2026-09-14),
 * put `ready` on top of `backswingTop` on 13, `contact` on the follow-
 * through or the recovery on most of the rest, and `finish` a fixed 0.2s
 * after that - never on the finish.
 *
 * What replaces each link, and why:
 *
 * - CONTACT is the moment the racket wrist passes a posture every stroke of
 *   that kind goes through at the ball - pose alone cannot see the ball, so
 *   it has to be a posture - declared per skill (`StrokeContact`), because
 *   the two strokes do not share one. Measured on the frames with the ball
 *   on the strings (2026-09-14):
 *   - Forehand: rising out of the bottom of the forward swing, the wrist
 *     passes 0.35 of the way up that swing's OWN rise - roughly the
 *     waist-height contact point coaches teach, but measured against the
 *     swing rather than in absolute torso lengths. An absolute level was
 *     tried first and is wrong: at the ball the height sat 0.36-0.84 torso
 *     lengths across eight clips (six players, real time and slow motion),
 *     and 0.4 fired six frames early on a flat-path swing whose wrist
 *     plateaus at 0.36-0.47 for the twelve frames before contact. As a
 *     share of each swing's rise the same moment sits at 0.22-0.50, mean
 *     0.33, and 0.35 lands every one of the eight within 3 frames of the
 *     ball. Its position along the shoulder line is NOT shared either: ~0
 *     for Nadal and Dimitrov, ~1 for Federer.
 *   - One-handed backhand: the wrist passes 1.0 shoulder widths along the
 *     shoulder line toward the racket side - arm extended out from the
 *     front shoulder - at 0.95-1.18 on all three clips with a visible ball,
 *     while its HEIGHT there ranged 0.10-0.38 (Federer takes low balls
 *     crouched), so a height cue lands 10 frames late on federer-b.
 *   Rejected for both: the global wrist speed maximum (usually the follow-
 *   through or the recovery), and the speed maximum inside the forward
 *   swing (right at 30fps, 10 frames early on both slow-motion clips - the
 *   wrist decelerates as the racket whips through).
 * - The FORWARD SWING is a rise of the wrist: from a low point to the high
 *   point above it, each found by a value-based walk (`EXTREMUM_TOLERANCE`,
 *   in torso lengths, so slow motion and real time share it). Every distinct
 *   rise in the clip is a candidate - a racket raised in the takeback, a
 *   second stroke, the recovery - and the biggest, fastest one that also
 *   moves the wrist across the body in the stroke's own direction wins;
 *   contact is placed inside the winner. Candidates are enumerated WITHOUT
 *   the contact cue on purpose: while the cue also generated them, an
 *   absolute level had to stay loose enough to fire on every real stroke,
 *   and then fired early on the ones whose wrist dawdles through it.
 *   None qualifying means the clip holds no stroke (dimitrov-rep1 is only a
 *   takeback; federer-backview opens after contact).
 * - BACKSWING TOP is where the racket wrist was furthest back along the
 *   shoulder line before the forward swing - measured in WORLD space along
 *   the line between the shoulders, so it follows the body's own turn
 *   rather than the camera's view of it.
 * - FINISH is the top of the forward swing's rise (forehand: wrapped over
 *   the far shoulder; backhand: extended high on the racket side).
 * - READY is the last still moment before the takeback - found by walking
 *   back from the backswing top through the takeback's motion to the first
 *   still frame. Not the first still frame before the top: the racket
 *   pauses AT the top, and that pause is not a ready position.
 *
 * Frames where the racket wrist is poorly tracked (`MIN_WRIST_VISIBILITY`)
 * are dropped before any of this: on a player seen from behind, the arm
 * passes behind the head in the follow-through and the model parks the
 * hidden wrist on the body centre - a fake plunge and re-rise that crossed
 * the contact height on all three back-view backhand clips.
 */

/** A walk to the bottom or top of the forward swing stops once the wrist has
 * come back this far (torso lengths) from the best value seen. */
const EXTREMUM_TOLERANCE = 0.25;

/** A forward swing rises at least this far (torso lengths) through contact.
 * Real strokes rise 0.79-1.98; clips that end at contact (federer-front,
 * 0.79) still clear it, a takeback lifting the racket to the chest does not
 * reach it without also failing `MIN_ACROSS_BODY`. */
const MIN_RISE = 0.6;

/** ...and carries the wrist at least this far (shoulder widths) in the
 * stroke's forward direction, measured along the shoulder line AS IT WAS AT
 * THE BOTTOM OF THE SWING, not each frame's own. A forehand carries the wrist
 * across the body largely by turning the trunk; measured against a shoulder
 * line that turns with it, that travel cancels out. On a phone forehand
 * (IMG_1015, 2026-09-18) the wrist swept 3.2 torso lengths across the image
 * and read 0.49 against the turning line - under the old 0.5 floor, so the
 * clip's only stroke was refused. Against the fixed line (2026-09-18, every
 * tennis fixture): real strokes 0.80-2.90 (forehands 1.37-2.90, the lowest
 * a one-handed backhand), rises that are not strokes 0.00-0.49 (takebacks,
 * racket lifts between points, a wind-up read as its own rise). The turning
 * line put those two groups at 0.49-2.4 against 0.00-0.47. 0.65 sits in the
 * gap. */
const MIN_ACROSS_BODY = 0.65;
// Production v1 measured travel against the moving shoulder line.
const LEGACY_MIN_ACROSS_BODY = 0.5;

/** The backswing-top walk along the shoulder line stops once the wrist has
 * come forward this far (shoulder widths) from the furthest-back point. */
const BACKSWING_TOLERANCE = 0.3;

/** The ready stance lasts while the wrist stays within this share of the
 * takeback's own amplitude of its closest-in point. */
const READY_STANCE_FRACTION = 0.3;

/** ...and while it has not yet travelled this share of that amplitude over
 * the next sixth of the takeback. Without it the stance appears to run into
 * the first frames of the turn, which is where federer-b's ready sat. */
const READY_LEAVE_FRACTION = 0.3;

/** A takeback carries the wrist at least this far back (shoulder widths). */
const MIN_TAKEBACK = 0.4;

/** Speed is measured over a lag of (forward-swing frames / this), and median-
 * filtered over the same number of samples each side. 1 frame at phone
 * frame rates; ~10 on a slow-motion clip, where per-frame motion is smaller
 * than per-frame landmark noise. */
const TEMPO_DIVISOR = 15;

/** Below this, a wrist sample is treated as untracked and skipped. */
const MIN_WRIST_VISIBILITY = 0.5;

/** A body jump (measurements.ts `bodyJumpImage`) this large, and this many
 * times the median jump in the frames around it, is an editing cut. Real
 * motion peaks at 0.04 on the tennis clips; the four cuts in them (another
 * player, another angle) jump 0.21-0.51, some spread over a blended frame
 * or two either side - hence the median of the wider neighbourhood rather
 * than the adjacent frames. */
const CUT_MIN_JUMP = 0.2;
const CUT_ISOLATION_RATIO = 3;

/** The posture that marks contact: `signal` ("height", torso lengths above
 * the hips, or "along", shoulder widths along the shoulder line in the
 * stroke's forward direction) rising through a level, declared EITHER
 * absolutely (`at`, in the signal's own units) or as `atFraction` of the
 * cue's own range across this forward swing. Exactly one of the two.
 *
 * Which one a stroke needs is a property of the stroke, not a preference:
 * - The one-handed backhand's cue is `along`, and reads 0.95-1.18 shoulder
 *   widths at the ball on all three clips with a visible ball. An absolute
 *   level fits that.
 * - The forehand's cue is `height`, and the ball sits at 0.36-0.84 torso
 *   lengths above the hips across eight clips - a 2.3x spread no absolute
 *   level can cover. Measured against the ball frame (2026-09-16), 0.4
 *   landed six frames early on a flat-path swing whose wrist plateaus
 *   between 0.36 and 0.47 for the twelve frames before contact, and four
 *   frames early on a clip whose wrist bumps to 0.61 and settles back to
 *   0.46 by the ball. As a fraction of each swing's own rise, contact sits
 *   at 0.22-0.50 (mean 0.33), and 0.35 puts all eight clips within three
 *   frames of the ball - the same amplitude-relative treatment `ready`
 *   already gets, and for the same reason: players of different heights,
 *   swing shapes and camera distances do not share an absolute number. */
export interface StrokeContact {
  signal: 'height' | 'along';
  at?: number;
  atFraction?: number;
}

/** Which way the racket wrist travels along the shoulder line (measured
 * toward the racket-arm shoulder) during the forward swing. */
export type StrokeDirection = 'toward_racket_side' | 'across_body';

/** Per-sample inputs, one entry per DETECTED frame, in frame order. */
export interface StrokeSamples {
  /** Racket wrist height above the hip centre, torso lengths, image space. */
  height: number[];
  /** Racket wrist x relative to the hip centre, torso lengths, image space. */
  x: number[];
  /** Racket wrist position along the shoulder line, world space, shoulder
   * widths, positive toward the racket-arm shoulder. */
  along: number[];
  /** Racket wrist offset perpendicular to the shoulder line, world space,
   * shoulder widths (measurements.ts `wristForwardOfShoulders`). */
  forward?: number[];
  /** Direction of the shoulder line in the horizontal plane, radians, world
   * space (measurements.ts `shoulderYawWorld`). With `along` and `forward`
   * it re-expresses the wrist against another frame's shoulder line. */
  shoulderYaw?: number[];
  /** Body jump since the previous sample, torso lengths - for cut detection. */
  bodyJump: number[];
  /** Racket wrist landmark visibility. */
  visibility: number[];
}

/** Positions into the StrokeSamples arrays, not frame indices. */
export interface StrokeEvents {
  ready: number;
  backswingTop: number;
  contact: number;
  finish: number;
  /** False when no forward swing qualifies. Every event is then sample 0, so a skill declaring validity.orderedPhases rejects the clip. */
  strokeFound: boolean;
  /** False when no still moment precedes the takeback - recording began
   * mid-motion. `ready` then equals `backswingTop`. */
  readyFound: boolean;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
}

function medianFilter(v: number[], radius: number): number[] {
  return v.map((_, i) => median(v.slice(Math.max(0, i - radius), i + radius + 1)));
}

/** Same walk as swing.ts's walkToExtremum, with an optional reach limit. */
function walkToExtremum(s: number[], start: number, dir: 1 | -1, wantMax: boolean, tolerance: number, maxReach = Infinity): number {
  let best = start;
  for (let p = start + dir; p >= 0 && p < s.length && Math.abs(p - start) <= maxReach; p += dir) {
    if (wantMax ? s[p]! > s[best]! : s[p]! < s[best]!) best = p;
    else if (Math.abs(s[p]! - s[best]!) > tolerance) break;
  }
  return best;
}

/** Splits the samples at editing cuts; returns each run as [start, end]
 * inclusive. */
function uncutRuns(samples: StrokeSamples): [number, number][] {
  const n = samples.height.length;
  const jump = samples.bodyJump;
  const runStarts = [0];
  for (let p = 1; p < n; p++) {
    const around = [p - 4, p - 3, p - 2, p + 2, p + 3, p + 4].filter((q) => q >= 1 && q < n).map((q) => jump[q]!);
    if (jump[p]! >= CUT_MIN_JUMP && jump[p]! >= CUT_ISOLATION_RATIO * median(around)) runStarts.push(p);
  }
  return runStarts.map((runStart, k) => [runStart, (runStarts[k + 1] ?? n) - 1]);
}

type ScoredStroke = StrokeEvents & { score: number };

/** Where the cue rises through its contact level inside one forward swing
 * (`low`..`high`, positions into the run's kept samples), or null if it never
 * does - a rise of the wrist that is not this stroke. */
function contactWithin(cue: number[], low: number, high: number, contactCue: StrokeContact): number | null {
  const { at, atFraction } = contactCue;
  if ((at === undefined) === (atFraction === undefined)) {
    throw new Error(`detectStroke: contact needs exactly one of "at" or "atFraction", got ${JSON.stringify(contactCue)}`);
  }
  let level = at;
  if (level === undefined) {
    const window = cue.slice(low, high + 1);
    const lowest = Math.min(...window);
    level = lowest + atFraction! * (Math.max(...window) - lowest);
  }
  for (let k = low + 1; k <= high; k++) if (cue[k - 1]! < level && cue[k]! >= level) return k;
  return null;
}

export function detectStroke(samples: StrokeSamples, direction: StrokeDirection, contactCue: StrokeContact): StrokeEvents {
  const n = samples.height.length;
  if (n < 3) throw new Error(`detectStroke: need at least 3 detected frames, got ${n}`);
  // Every stroke in every uncut stretch, strongest first. A clip holding two
  // strokes - or two shots edited together - whose strongest stroke was
  // already under way when recording (or the shot) began is still a usable
  // clip: prefer the strongest COMPLETE one.
  const strokes = uncutRuns(samples).flatMap(([start, end]) => strokesInRun(samples, direction, contactCue, start, end));
  strokes.sort((a, b) => b.score - a.score);
  const chosen = strokes.find((e) => e.readyFound) ?? strokes[0];
  if (!chosen) return { ready: 0, backswingTop: 0, contact: 0, finish: 0, strokeFound: false, readyFound: false };
  const { score: _score, ...events } = chosen;
  return events;
}

function strokesInRun(samples: StrokeSamples, direction: StrokeDirection, contactCue: StrokeContact, start: number, end: number): ScoredStroke[] {
  // Positions (into `samples`) of the tracked samples inside the run.
  const kept: number[] = [];
  for (let p = start; p <= end; p++) if (samples.visibility[p]! >= MIN_WRIST_VISIBILITY) kept.push(p);
  if (kept.length < 3) return [];

  const sign = direction === 'toward_racket_side' ? 1 : -1;
  const h = medianFilter(kept.map((p) => samples.height[p]!), 2);
  const along = medianFilter(kept.map((p) => sign * samples.along[p]!), 2);
  const m = kept.length;
  const speedAt = (lag: number, radius: number) => medianFilter(kept.map((p, k) => {
    // The first `lag` samples have no history; measure them forward instead
    // of reading 0, which would make every clip open on a "still" moment.
    const [a, b] = k >= lag ? [kept[k - lag]!, p] : [p, kept[Math.min(m - 1, k + lag)]!];
    return Math.hypot(samples.x[b]! - samples.x[a]!, samples.height[b]! - samples.height[a]!) / lag;
  }), radius);
  const speed = speedAt(1, 2);

  // Wrist position along the shoulder line of sample `from`, for every
  // sample - see MIN_ACROSS_BODY for why the line is held fixed. Signed like
  // `along` (positive in the stroke's forward direction) and median-filtered
  // the same way.
  const rawAlong = kept.map((p) => samples.along[p]!);
  const rawForward = samples.forward;
  const yaw = samples.shoulderYaw;
  const acrossBodyFrom = (low: number, contact: number, high: number): number => {
    // Legacy definitions use the moving shoulder line and its original floor.
    if (!rawForward || !yaw) return Math.max(...along.slice(contact, high + 1)) - Math.min(...along.slice(low, contact + 1));
    const fixed = medianFilter(rawAlong.map((a, k) => {
      const turn = yaw[kept[k]!]! - yaw[kept[low]!]!;
      return sign * (a * Math.cos(turn) - rawForward[kept[k]!]! * Math.sin(turn));
    }), 2);
    return Math.max(...fixed.slice(contact, high + 1)) - Math.min(...fixed.slice(low, contact + 1));
  };

  const candidates: { contact: number; low: number; high: number; score: number }[] = [];
  const cue = contactCue.signal === 'height' ? h : along;
  // Every rise of the wrist that could be a forward swing, enumerated WITHOUT
  // the contact cue: walking out from any sample inside one rise lands on that
  // rise's own bottom and top, so the distinct (bottom, top) pairs are the
  // distinct rises. The cue used to do double duty - generate the candidates
  // AND place contact inside them - which is why an absolute level had to be
  // loose enough to fire on every real stroke, and then fired early on the
  // ones whose wrist dawdles through it.
  const seen = new Set<string>();
  for (let k = 0; k < m; k++) {
    const low = walkToExtremum(h, k, -1, false, EXTREMUM_TOLERANCE);
    const high = walkToExtremum(h, k, 1, true, EXTREMUM_TOLERANCE);
    if (high <= low) continue;
    const key = `${low}|${high}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const rise = h[high]! - h[low]!;
    if (rise < MIN_RISE) continue;
    const contact = contactWithin(cue, low, high, contactCue);
    if (contact === null) continue;
    const acrossBody = acrossBodyFrom(low, contact, high);
    if (acrossBody < (samples.forward ? MIN_ACROSS_BODY : LEGACY_MIN_ACROSS_BODY)) continue;
    candidates.push({ contact, low, high, score: rise * Math.max(...speed.slice(low, high + 1)) });
  }

  const eventsFor = ({ contact, low, high, score }: { contact: number; low: number; high: number; score: number }): ScoredStroke => {
    const forwardSwing = high - low;
    // Furthest back along the shoulder line, no earlier than a couple of
    // forward swings before the bottom - beyond that is a previous rally shot.
    const backswingTop = Math.min(
      walkToExtremum(along, contact, -1, false, BACKSWING_TOLERANCE, contact - low + 2 * forwardSwing),
      low,
    );

    // Ready is found on the wrist's distance OUT FROM THE BODY, not on its
    // position along the shoulder line. Both say "the takeback has not
    // started yet", but only the first is monotone through a modern loop
    // takeback: on the 2010 Nadal front-view clip the wrist passes further
    // forward ALONG the shoulder line mid-takeback (-0.04 shoulder widths at
    // frame 330, racket already up and back) than it ever sits in the ready
    // stance (-0.19), and the search stopped there. Out-from-the-body, the
    // same takeback runs 0.1 -> 0.6 torso lengths without reversing.
    //
    // `awayFromBody` is signed so that it INCREASES toward the backswing top
    // whichever side the wrist ends up: a forehand takes the racket out to
    // the racket side, a one-handed backhand across to the other, and the
    // ready stance sits between them with the hands near the body's middle.
    const lag = Math.max(1, Math.round(forwardSwing / TEMPO_DIVISOR));
    // Median-filtered over the stroke's own tempo: the racket crossing the
    // face mid-takeback makes the wrist flicker by more than the tolerance.
    const slowAlong = medianFilter(along, 2 * lag);
    const slowX = medianFilter(kept.map((p) => samples.x[p]!), 2 * lag);
    const outward = Math.sign(slowX[backswingTop]!) || 1;
    const awayFromBody = slowX.map((v) => -outward * v);
    // The closest the wrist comes to the body before the backswing top - the
    // ready stance's own position, whichever stance the player uses.
    let closestIn = 0;
    for (let k = 0; k < backswingTop; k++) if (awayFromBody[k]! > awayFromBody[closestIn]!) closestIn = k;
    // Everything below is measured as a share of THIS takeback's amplitude,
    // never in absolute units: a stance with the racket already held out in
    // front (nadal, 0.29 torso lengths of travel to the top) and one with the
    // hands at the waist (nadal-2010, 0.83) cannot share an absolute number.
    const takeback = awayFromBody[closestIn]! - awayFromBody[backswingTop]!;
    // The LAST moment in the stance, not the first: an 18s clip holds several
    // quiet moments - a recovery from the previous ball, a walk back to
    // position - and only the one the takeback leaves from is this stroke's
    // ready position. Two conditions make a frame part of the stance: the
    // wrist is still in close to the body, and it has not started leaving
    // (over the next sixth of the takeback it travels a fraction of the
    // takeback's own amplitude). Both sides of each comparison scale with
    // playback speed, so slow motion needs no separate case.
    const leaveWindow = Math.max(3, Math.round((backswingTop - closestIn) / 6));
    const MIN_STANCE_FRAMES = Math.max(3, Math.round(leaveWindow / 2));
    const inStance = (k: number): boolean => {
      if (awayFromBody[k]! < awayFromBody[closestIn]! - READY_STANCE_FRACTION * takeback) return false;
      const ahead = awayFromBody[Math.min(backswingTop, k + leaveWindow)]!;
      return awayFromBody[k]! - ahead <= READY_LEAVE_FRACTION * takeback;
    };
    // A stance is a STRETCH of frames, not one frame that happens to qualify:
    // a pause partway through the takeback (the racket hanging at the top of
    // a loop) satisfies both conditions for a few frames at a time, and
    // picking those made `ready` jump by 70 frames between a clip and a
    // half-frame-rate copy of it.
    let ready = closestIn;
    let runStart: number | null = null;
    for (let k = closestIn; k <= backswingTop; k++) {
      if (k < backswingTop && inStance(k)) {
        runStart ??= k;
        continue;
      }
      if (runStart !== null && k - runStart >= MIN_STANCE_FRAMES) ready = k - 1;
      runStart = null;
    }
    // A ready position was captured when the clip holds a real takeback in
    // front of it: the wrist travels at least MIN_TAKEBACK back along the
    // shoulder line between `ready` and the top. A clip that opens at the top
    // (or part-way down the takeback) has nowhere near that, and is rejected
    // as incomplete rather than scored against a ready stance it never shows.
    //
    // Deliberately NOT "ready is not the first frame, or the first frame is
    // still": stillness is measured against the stroke's own peak speed, and
    // a stance that qualifies on one recording fails on a half-frame-rate
    // copy of it - that clause alone moved `ready` from 3 to 74 between two
    // recordings of the same clip.
    const readyFound = slowAlong[ready]! - slowAlong[backswingTop]! >= MIN_TAKEBACK;
    return {
      ready: kept[readyFound ? ready : backswingTop]!,
      backswingTop: kept[backswingTop]!,
      contact: kept[contact]!,
      finish: kept[high]!,
      strokeFound: true,
      readyFound,
      score,
    };
  };

  return candidates.map(eventsFor);
}
