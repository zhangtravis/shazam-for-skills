/**
 * Key events of ONE volleyball spike - the approach jump and the hit - located
 * from two body signals: how high the hitting wrist is, and how high the hips
 * are (both image space, up-positive).
 *
 * Built the way `swing.ts` was built, and for the same reason it gives: the
 * per-phase strategies that chain a backward walk off an anchor cannot serve
 * clips at different playback rates. Volleyball makes that unavoidable rather
 * than unlucky. Its usable reference footage is instructional slow motion -
 * harvesting found no other kind that holds one athlete, side-on, with a ball
 * actually struck (ten searches, 31 videos, 2026-09-27) - and the four clips
 * that survived span roughly 8x in slowdown:
 *
 *   elevate-a           228 frames @ 59.94fps   near real time
 *   torq-approach-a     165 frames @ 29.97fps   ~3x slow
 *   torq-spike-b        672 frames @ 59.94fps   ~4x slow
 *   torq-outside-lefty 1559 frames @ 29.97fps   ~8x slow
 *
 * Measured on those four: a 9-frame smoothing window stops the backward walk
 * 1-2 frames from its own anchor on the two slowest, because nine frames of an
 * 8x-slowed clip holds almost no motion. Declaring that window in SECONDS does
 * not help either - clip-seconds are not motion-seconds, and nothing in the
 * file says how slowed the footage is. So every search here is value-based,
 * exactly as swing.ts's are: it stops once the hips have come back up by a
 * fraction of the clip's OWN hip range. That is independent of frame rate and
 * of playback speed.
 *
 * Contact is the global maximum of wrist height. The ball is invisible to
 * MediaPipe (ADR 0016 limit 2), so the hitting hand's highest point is the
 * proxy - verified by eye against the ball on both committed fixtures.
 */

/** Hip height is smoothed by this many frames before anything is searched.
 * Jitter removal ONLY - single-frame landmark noise is 1-2 frames wide at any
 * capture rate, so a fixed tiny window is honest here in a way a search window
 * would not be. Swept 3/5/9 against hand-read plants on all four clips: 3 and
 * 5 land within 3 frames, 9 lands exactly, and 3 is kept because it makes no
 * assumption about how much motion a frame holds. */
const JITTER_WINDOW = 3;

/**
 * A walk away from the jump's apex stops once the hips have risen this
 * fraction of the clip's own hip range above the lowest point seen so far.
 *
 * Swept against the four clips' hand-read plants: 0.05-0.20 breaks elevate-a
 * (it stops 35 frames late, on a bump during the drive out of the crouch);
 * 0.22 through 0.60 all give the same answer on all four, within 3 frames of
 * hand-read. 0.35 sits mid-plateau rather than one step from the cliff at
 * 0.21 - the same reasoning `SMOOTHING_WINDOW` uses for 9 over 7.
 */
const PROMINENCE = 0.35;

export interface SpikeSamples {
  /** Hitting-wrist height, image space, up-positive, one per DETECTED frame. */
  wrist: number[];
  /** Hip-centre height, image space, up-positive, one per detected frame. */
  hip: number[];
  /** Original frame indices, when the samples are a subset of the clip. */
  frame?: number[];
}

/**
 * Two events, not three. The same walk run FORWARD finds a landing, and on two
 * of the three reference clips it stops at the final frame: instructional
 * footage cuts shortly after the hit, so the hips are still falling when the
 * clip ends and the walk has nothing to reverse against. A phase that silently
 * returns "the last frame" is the anchor-collapse failure in a new costume.
 * Add `landing` when a clip holds the landing and the settle after it
 * (2026-10-07).
 */
export interface SpikeEvents {
  /** Deepest crouch of the approach - the last moment before the drive up. */
  plant: number;
  /** Highest point of the hitting hand. Proxy for ball contact. */
  contact: number;
}

/** Centred moving average over `JITTER_WINDOW` frames. */
function smoothJitter(values: number[]): number[] {
  const half = Math.floor(JITTER_WINDOW / 2);
  return values.map((_, i) => {
    let sum = 0, n = 0;
    for (let j = Math.max(0, i - half); j <= Math.min(values.length - 1, i + half); j++) {
      sum += values[j]!;
      n++;
    }
    return sum / n;
  });
}

/** Percentile of a copy, used for the range so one bad landmark frame cannot
 * set the scale every threshold is measured against. */
function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]!;
}

/**
 * From `apex`, walk backward keeping the lowest value seen, and stop once the
 * signal has come back up by `tolerance` above it. Returns the index of that
 * lowest value.
 *
 * This is a prominence walk, not a nearest-reversal walk: a shallow wobble on
 * the way down - of which an 8x-slowed clip has many, each spread over dozens
 * of frames - does not end it, but a real reversal does.
 */
function lowestBefore(signal: number[], apex: number, tolerance: number): number {
  let best = apex;
  let lowest = signal[apex]!;
  for (let i = apex - 1; i >= 0; i--) {
    const v = signal[i]!;
    if (v < lowest) {
      lowest = v;
      best = i;
      continue;
    }
    if (v - lowest > tolerance) break;
  }
  return best;
}

export function detectSpike(samples: SpikeSamples): SpikeEvents {
  const n = samples.wrist.length;
  if (n < 3 || samples.hip.length !== n) {
    throw new Error(
      `detectSpike: need at least 3 detected frames with both signals, got ${n} wrist and ${samples.hip.length} hip`,
    );
  }
  const wrist = smoothJitter(samples.wrist);
  const hip = smoothJitter(samples.hip);

  let contact = 0;
  for (let i = 1; i < n; i++) if (wrist[i]! > wrist[contact]!) contact = i;

  // The apex of the jump, searched only up to contact: the athlete is highest
  // at or just before the hit, and looking past it would let a second rep (or
  // the athlete walking back toward the camera) win.
  let apex = 0;
  for (let i = 1; i <= contact; i++) if (hip[i]! > hip[apex]!) apex = i;

  const tolerance = PROMINENCE * (percentile(hip, 0.95) - percentile(hip, 0.05));
  const plant = lowestBefore(hip, apex, tolerance);

  const at = (i: number) => samples.frame?.[i] ?? i;
  return { plant: at(plant), contact: at(contact) };
}
