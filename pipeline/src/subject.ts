// Pick the moving person out of a multi-pose extraction.
//
// Lives in pipeline/ (pure, no I/O) rather than scripts/ because all three
// extraction callers need it: the phone (app/lib/onDeviceExtraction.ts), the
// Mac reference harness (scripts/iosExtraction.ts) and the CLI
// (scripts/selectMovingSubject.ts). A copy per caller is exactly the drift
// ADR 0015 set out to prevent.
//
// MediaPipe Pose returns poses with NO identity: nothing links pose 0 in one
// frame to pose 0 in the next, and with `num_poses: 1` you get one arbitrary
// person with no indication that others were there. Measured on real
// volleyball footage (2026-09-06): both `JZMumTtAe5s` and `CSIhUzuAVAM` track
// a bystander standing at the net for the whole clip - 100% detection, clean
// continuity, and the spiker's jump never appears in the data at all.
//
// So: extract with `--num-poses N`, link the per-frame poses into tracks here,
// and keep the track that actually moves. A coach or setter standing still
// scores near zero; an athlete who runs in and jumps scores high.
import type { FrameLandmarks, Landmark } from './types';

const LEFT_HIP = 23;
const RIGHT_HIP = 24;

/** One pose within a frame. The extractor writes `poses` only when it was
 * asked for more than one and found more than one; a single-pose frame keeps
 * carrying `image`/`world` directly, which `posesIn` normalizes over. */
export interface PoseCandidate {
  image: Landmark[];
  world: number[][];
}

export interface MultiPoseFrame {
  frameIdx: number;
  timestampMs: number;
  detected: boolean;
  image?: Landmark[];
  world?: number[][];
  poses?: PoseCandidate[];
}

/** Every pose in a frame, whether it came from `poses` or the flat
 * `image`/`world` pair. An undetected frame has none. */
export function posesIn(frame: MultiPoseFrame): PoseCandidate[] {
  if (!frame.detected) return [];
  if (frame.poses?.length) return frame.poses;
  if (frame.image && frame.world) return [{ image: frame.image, world: frame.world }];
  return [];
}

function hipOf(pose: PoseCandidate): [number, number] {
  const left = pose.image[LEFT_HIP]!;
  const right = pose.image[RIGHT_HIP]!;
  return [(left[0] + right[0]) / 2, (left[1] + right[1]) / 2];
}

export interface Track {
  id: number;
  /** frame index -> which pose in that frame belongs to this track */
  poseByFrame: Map<number, number>;
  /** Total distance the hip centre travelled, in frame widths. This is the
   * "is this person moving" score. */
  pathLength: number;
  /** Highest minus lowest hip position. A jump shows up here and a walk does
   * not, which separates an athlete from a bystander crossing the background. */
  verticalRange: number;
  firstFrame: number;
  lastFrame: number;
  frameCount: number;
}

/** Mean hip movement per tracked frame - "how fast did this person move",
 * independent of how long they were on screen. This is the default ranking,
 * and `pathLength` is NOT: measured on JZMumTtAe5s, a blocker shuffling in
 * the foreground for all 301 frames accumulated a longer path (1.023) than
 * the hitter who ran in and jumped during 88 of them (0.680), so ranking by
 * total distance picked exactly the wrong person. Per-frame speed separates
 * them 0.0034 against 0.0077. */
export function meanSpeed(track: Track): number {
  return track.frameCount > 0 ? track.pathLength / track.frameCount : 0;
}

/** How a track is ranked when choosing the subject.
 * - `speed` (default): who moved fastest while on screen.
 * - `vertical`: who changed height most - a jump or a squat, not a walk.
 * - `path`: who covered the most ground in total. Biased toward whoever is
 *   on screen longest; kept because it is the right answer when every
 *   candidate is present for the whole clip. */
export type RankBy = 'speed' | 'vertical' | 'path';

export function scoreTrack(track: Track, rankBy: RankBy = 'speed'): number {
  if (rankBy === 'vertical') return track.verticalRange;
  if (rankBy === 'path') return track.pathLength;
  return meanSpeed(track);
}

export interface TrackingOptions {
  /** How far a hip may move between frames and still be the same person, in
   * frame widths. Too tight fragments a real jump into several tracks; too
   * loose lets two people merge into one. 0.12 holds for a spike approach at
   * 30fps. */
  maxLinkDistance?: number;
  /** How many frames a track may go unmatched before it is closed - covers an
   * occlusion behind another player or a missed detection. */
  maxGapFrames?: number;
}

/**
 * Greedy nearest-neighbour association of per-frame poses into per-person
 * tracks. Greedy rather than optimal (Hungarian) on purpose: with two or three
 * people who are metres apart, the nearest match IS the right match, and an
 * assignment algorithm would add a dependency and a page of code to change no
 * outcome. If a clip ever has people passing within a hip-width of each other,
 * that clip fails the "one athlete, clearly visible" screening rule anyway.
 */
export function buildTracks(frames: MultiPoseFrame[], options: TrackingOptions = {}): Track[] {
  const maxLinkDistance = options.maxLinkDistance ?? 0.12;
  const maxGapFrames = options.maxGapFrames ?? 8;

  interface Open { track: Track; lastHip: [number, number]; lastSeen: number; hipYs: number[] }
  const open: Open[] = [];
  const closed: Track[] = [];
  let nextId = 0;

  frames.forEach((frame, position) => {
    const poses = posesIn(frame);
    const hips = poses.map(hipOf);
    const taken = new Set<number>();

    // Each open track claims its nearest unclaimed pose within the gate.
    for (const entry of open) {
      let best = -1;
      let bestDist = Infinity;
      hips.forEach((hip, i) => {
        if (taken.has(i)) return;
        const dist = Math.hypot(hip[0] - entry.lastHip[0], hip[1] - entry.lastHip[1]);
        if (dist < bestDist) { bestDist = dist; best = i; }
      });
      if (best === -1 || bestDist > maxLinkDistance) continue;
      taken.add(best);
      entry.track.poseByFrame.set(frame.frameIdx, best);
      entry.track.pathLength += bestDist;
      entry.track.lastFrame = frame.frameIdx;
      entry.track.frameCount += 1;
      entry.lastHip = hips[best]!;
      entry.lastSeen = position;
      entry.hipYs.push(hips[best]![1]);
    }

    // Anything left over is a person we have not seen before.
    hips.forEach((hip, i) => {
      if (taken.has(i)) return;
      const track: Track = {
        id: nextId++,
        poseByFrame: new Map([[frame.frameIdx, i]]),
        pathLength: 0,
        verticalRange: 0,
        firstFrame: frame.frameIdx,
        lastFrame: frame.frameIdx,
        frameCount: 1,
      };
      open.push({ track, lastHip: hip, lastSeen: position, hipYs: [hip[1]] });
    });

    for (let i = open.length - 1; i >= 0; i--) {
      if (position - open[i]!.lastSeen <= maxGapFrames) continue;
      open[i]!.track.verticalRange = range(open[i]!.hipYs);
      closed.push(open[i]!.track);
      open.splice(i, 1);
    }
  });

  for (const entry of open) {
    entry.track.verticalRange = range(entry.hipYs);
    closed.push(entry.track);
  }
  return closed.sort((a, b) => meanSpeed(b) - meanSpeed(a));
}

function range(values: number[]): number {
  return values.length ? Math.max(...values) - Math.min(...values) : 0;
}

export interface SelectionOptions extends TrackingOptions {
  /** Which score decides. Defaults to `speed` - see RankBy. */
  rankBy?: RankBy;
  /** A track must cover at least this share of detected frames to be eligible.
   * Without it, a two-frame flicker on a spectator can out-score the athlete
   * per frame and win.
   *
   * 0.1, not higher: one repetition is a small fraction of an instructional
   * clip. On CSIhUzuAVAM the hitter's jump covers 95 of 583 detected frames -
   * 16% - so a 20% floor excluded the very person being looked for. */
  minCoverage?: number;
}

/**
 * The moving subject's track, or null when there is nothing to choose between.
 * Ranked by `scoreTrack` - by default per-frame speed, because the question is
 * "who is moving", not "who has been on screen longest".
 */
export function selectMovingTrack(
  frames: MultiPoseFrame[],
  options: SelectionOptions = {},
): Track | null {
  const minCoverage = options.minCoverage ?? 0.1;
  const detectedFrames = frames.filter((f) => posesIn(f).length > 0).length;
  if (detectedFrames === 0) return null;
  const tracks = buildTracks(frames, options);
  const rankBy = options.rankBy ?? 'speed';
  const eligible = tracks.filter((t) => t.frameCount / detectedFrames >= minCoverage);
  const ranked = [...(eligible.length ? eligible : tracks)].sort((a, b) => scoreTrack(b, rankBy) - scoreTrack(a, rankBy));
  return ranked[0] ?? null;
}

/**
 * Rewrite a multi-pose extraction as an ordinary single-pose one carrying only
 * the chosen track. Frames where that person was not found become
 * `detected: false` - which is honest, and is what every downstream consumer
 * already knows how to skip. Deliberately NOT falling back to another person's
 * pose in those frames: that is the exact failure this whole module exists to
 * remove.
 */
export function framesForTrack(frames: MultiPoseFrame[], track: Track): FrameLandmarks[] {
  return frames.map((frame) => {
    const poseIndex = track.poseByFrame.get(frame.frameIdx);
    const poses = posesIn(frame);
    const chosen = poseIndex === undefined ? undefined : poses[poseIndex];
    if (!chosen) {
      return { frameIdx: frame.frameIdx, timestampMs: frame.timestampMs, detected: false } as FrameLandmarks;
    }
    return {
      frameIdx: frame.frameIdx,
      timestampMs: frame.timestampMs,
      detected: true,
      image: chosen.image,
      world: chosen.world,
    } as FrameLandmarks;
  });
}


export interface AthleteFramesResult {
  /** The frames to analyse. Either the chosen person's, or the input
   * unchanged when there was no real choice to make. */
  frames: FrameLandmarks[];
  /** False when selection was skipped because the footage is effectively
   * single-person. */
  selected: boolean;
  track: Track | null;
  /** Share of detected frames that held more than one person. */
  multiPoseFraction: number;
  /** Share of detected frames the chosen person appears in. Low means the
   * track fragmented - see the doc comment below. */
  retention: number;
}

/**
 * The one decision every extraction caller needs: analyse everyone-in-frame
 * as-is, or pick the athlete out of them.
 *
 * **Selection is skipped unless there is a real choice to make.** Measured
 * 2026-09-15 on `elevate-b`, a clean single-shot clip of one athlete: exactly
 * 2 of 228 frames held a second person (a passer-by at the edge for a
 * thirty-third of a second), selection ran on the strength of those two
 * frames, the athlete's own track had fragmented across a detection gap, and
 * the winning fragment covered 110/228 frames. Single-pose extraction of the
 * same clip kept 226/227. Half the clip was discarded to resolve an ambiguity
 * that did not meaningfully exist.
 *
 * So: below `minMultiPoseFraction`, the footage is treated as single-person
 * and passed through untouched. Above it, the athlete is chosen, and
 * `retention` reports how much of the clip that cost - a caller should say so
 * out loud, because a low retention on SINGLE-SHOT footage means the track
 * fragmented rather than that the clip has several people in it.
 *
 * Retention is expected to be low on footage with hidden cuts: a cut ends one
 * track and starts another, so no single person spans the clip. That is not a
 * selection failure, it is the clip failing the "one continuous shot" rule
 * that reference footage has to meet anyway.
 */
export function chooseAthleteFrames(
  frames: MultiPoseFrame[],
  options: SelectionOptions & { minMultiPoseFraction?: number } = {},
): AthleteFramesResult {
  const minMultiPoseFraction = options.minMultiPoseFraction ?? 0.05;
  const detected = frames.filter((f) => posesIn(f).length > 0).length;
  const withChoice = frames.filter((f) => posesIn(f).length > 1).length;
  const multiPoseFraction = detected > 0 ? withChoice / detected : 0;
  const passthrough = (): AthleteFramesResult => ({
    frames: frames as FrameLandmarks[],
    selected: false,
    track: null,
    multiPoseFraction,
    retention: detected > 0 ? 1 : 0,
  });

  if (detected === 0 || multiPoseFraction < minMultiPoseFraction) return passthrough();
  const track = selectMovingTrack(frames, options);
  if (!track) return passthrough();
  const chosen = framesForTrack(frames, track);
  return {
    frames: chosen,
    selected: true,
    track,
    multiPoseFraction,
    retention: detected > 0 ? chosen.filter((f) => f.detected).length / detected : 0,
  };
}
