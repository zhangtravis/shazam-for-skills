import { describe, expect, it } from 'vitest';
import type { Landmark } from '../src/types';
import { buildTracks, chooseAthleteFrames, framesForTrack, meanSpeed, posesIn, scoreTrack, selectMovingTrack, type MultiPoseFrame, type PoseCandidate } from '../src/subject';

/** A pose whose hips sit at (x, y). Only landmarks 23/24 are read; the rest
 * exist so the shape matches what the extractor emits. */
function poseAt(x: number, y: number): PoseCandidate {
  const image = Array.from({ length: 33 }, () => [0, 0, 0, 1]) as Landmark[];
  image[23] = [x, y, 0, 1];
  image[24] = [x, y, 0, 1];
  return { image, world: Array.from({ length: 33 }, () => [0, 0, 0]) };
}

function frame(frameIdx: number, poses: PoseCandidate[]): MultiPoseFrame {
  return { frameIdx, timestampMs: frameIdx * 33, detected: poses.length > 0, poses };
}

/** A stationary bystander plus an athlete who runs across frame and jumps -
 * the exact shape of the volleyball clips this module was written for. */
function bystanderAndAthlete(count = 30): MultiPoseFrame[] {
  return Array.from({ length: count }, (_, i) => {
    const bystander = poseAt(0.8, 0.5);
    const t = i / (count - 1);
    const athlete = poseAt(0.15 + t * 0.5, 0.6 - Math.sin(t * Math.PI) * 0.25);
    return frame(i, [bystander, athlete]);
  });
}

describe('posesIn', () => {
  it('reads a multi-pose frame', () => {
    expect(posesIn(frame(0, [poseAt(0.2, 0.5), poseAt(0.8, 0.5)]))).toHaveLength(2);
  });

  it('treats a flat single-pose frame as one pose, so old extractions still work', () => {
    const pose = poseAt(0.5, 0.5);
    const flat: MultiPoseFrame = { frameIdx: 0, timestampMs: 0, detected: true, image: pose.image, world: pose.world };
    expect(posesIn(flat)).toHaveLength(1);
  });

  it('returns nothing for an undetected frame', () => {
    expect(posesIn({ frameIdx: 0, timestampMs: 0, detected: false })).toEqual([]);
  });
});

describe('buildTracks', () => {
  it('separates two people into two tracks and ranks the mover first', () => {
    const tracks = buildTracks(bystanderAndAthlete());
    expect(tracks).toHaveLength(2);
    expect(tracks[0]!.pathLength).toBeGreaterThan(0.5);   // the athlete
    expect(tracks[1]!.pathLength).toBeCloseTo(0, 6);      // the bystander
  });

  it('keeps one person on one track even when MediaPipe reorders the poses', () => {
    // Pose order is not stable across frames - the whole reason association
    // happens by position rather than by index.
    const frames = Array.from({ length: 20 }, (_, i) => {
      const a = poseAt(0.2 + i * 0.01, 0.5);
      const b = poseAt(0.8, 0.5);
      return frame(i, i % 2 === 0 ? [a, b] : [b, a]);
    });
    const tracks = buildTracks(frames);
    expect(tracks).toHaveLength(2);
    expect(tracks[0]!.frameCount).toBe(20);
    expect(tracks[1]!.frameCount).toBe(20);
  });

  it('records vertical range, which is what separates a jump from a walk', () => {
    const walker = Array.from({ length: 20 }, (_, i) => frame(i, [poseAt(0.1 + i * 0.04, 0.5)]));
    const jumper = Array.from({ length: 20 }, (_, i) => frame(i, [poseAt(0.5, 0.6 - Math.sin((i / 19) * Math.PI) * 0.3)]));
    expect(buildTracks(walker)[0]!.verticalRange).toBeCloseTo(0, 6);
    expect(buildTracks(jumper)[0]!.verticalRange).toBeGreaterThan(0.25);
  });

  it('starts a new track when a body jumps further than a body can move', () => {
    // A hard identity switch must NOT be absorbed into one track - that would
    // reproduce the bug this module exists to catch.
    const frames = [
      ...Array.from({ length: 10 }, (_, i) => frame(i, [poseAt(0.2, 0.5)])),
      ...Array.from({ length: 10 }, (_, i) => frame(i + 10, [poseAt(0.9, 0.5)])),
    ];
    expect(buildTracks(frames, { maxGapFrames: 2 })).toHaveLength(2);
  });

  it('bridges a short occlusion rather than splitting the person in two', () => {
    const frames = [
      ...Array.from({ length: 10 }, (_, i) => frame(i, [poseAt(0.2 + i * 0.01, 0.5)])),
      ...Array.from({ length: 3 }, (_, i) => frame(i + 10, [])),
      ...Array.from({ length: 10 }, (_, i) => frame(i + 13, [poseAt(0.3 + i * 0.01, 0.5)])),
    ];
    const tracks = buildTracks(frames, { maxGapFrames: 8 });
    expect(tracks).toHaveLength(1);
    expect(tracks[0]!.frameCount).toBe(20);
  });

  it('has nothing to track in an empty extraction', () => {
    expect(buildTracks([])).toEqual([]);
    expect(buildTracks([{ frameIdx: 0, timestampMs: 0, detected: false }])).toEqual([]);
  });
});

describe('ranking', () => {
  /** The measured JZMumTtAe5s shape: a blocker who shuffles in the foreground
   * for every frame, and a hitter who runs in and jumps during a third of
   * them. Total path picks the blocker; per-frame speed picks the hitter. */
  function blockerAndLateHitter(): MultiPoseFrame[] {
    // The blocker never stops fidgeting: a steady 0.004 of frame width per
    // frame, for all 300 frames, matching the 0.0034 measured on the real
    // clip. Over the whole clip that totals more distance than the hitter
    // covers in his 88.
    const shuffle = (i: number) => 0.75 + 0.004 * Math.abs(5 - (i % 10));
    return Array.from({ length: 300 }, (_, i) => {
      const blocker = poseAt(shuffle(i), 0.5);
      const hitting = i >= 106 && i < 194;
      if (!hitting) return frame(i, [blocker]);
      const t = (i - 106) / 87;
      return frame(i, [blocker, poseAt(0.15 + t * 0.35, 0.6 - Math.sin(t * Math.PI) * 0.18)]);
    });
  }

  it('ranks by per-frame speed, not total distance covered', () => {
    const frames = blockerAndLateHitter();
    const tracks = buildTracks(frames);
    const blocker = tracks.find((t) => t.frameCount === 300)!;
    const hitter = tracks.find((t) => t.frameCount === 88)!;
    // The blocker really does cover more ground in total - that is the trap.
    expect(blocker.pathLength).toBeGreaterThan(hitter.pathLength);
    expect(meanSpeed(hitter)).toBeGreaterThan(meanSpeed(blocker));
    expect(selectMovingTrack(frames)!.frameCount).toBe(88);
  });

  it('can rank by vertical range instead, which favours a jump over a walk', () => {
    const frames = blockerAndLateHitter();
    const chosen = selectMovingTrack(frames, { rankBy: 'vertical', minCoverage: 0.2 })!;
    expect(chosen.frameCount).toBe(88);
    expect(chosen.verticalRange).toBeGreaterThan(0.15);
  });

  it('ranking by path reproduces the old, wrong answer - kept deliberately', () => {
    const frames = blockerAndLateHitter();
    expect(selectMovingTrack(frames, { rankBy: 'path' })!.frameCount).toBe(300);
  });

  it('scoreTrack dispatches on the ranking asked for', () => {
    const track = buildTracks(blockerAndLateHitter()).find((t) => t.frameCount === 88)!;
    expect(scoreTrack(track, 'path')).toBe(track.pathLength);
    expect(scoreTrack(track, 'vertical')).toBe(track.verticalRange);
    expect(scoreTrack(track)).toBeCloseTo(meanSpeed(track), 10);
  });
});

describe('selectMovingTrack', () => {
  it('picks the athlete over the bystander', () => {
    const frames = bystanderAndAthlete();
    const track = selectMovingTrack(frames)!;
    // The athlete's pose is index 1 in every frame of this fixture.
    expect(track.poseByFrame.get(0)).toBe(1);
    expect(track.pathLength).toBeGreaterThan(0.5);
  });

  it('ignores a brief flicker that moves fast but covers almost no frames', () => {
    const frames = Array.from({ length: 40 }, (_, i) => {
      const athlete = poseAt(0.2 + i * 0.01, 0.5);
      // A spectator appears for two frames and moves a long way between them.
      const extras = i >= 20 && i <= 21 ? [poseAt(i === 20 ? 0.60 : 0.68, 0.9)] : [];
      return frame(i, [athlete, ...extras]);
    });
    const track = selectMovingTrack(frames)!;
    expect(track.frameCount).toBe(40);
  });

  it('returns null when nothing was detected at all', () => {
    expect(selectMovingTrack([{ frameIdx: 0, timestampMs: 0, detected: false }])).toBeNull();
  });
});

describe('framesForTrack', () => {
  it('emits an ordinary single-pose extraction for the chosen person', () => {
    const frames = bystanderAndAthlete(10);
    const selected = framesForTrack(frames, selectMovingTrack(frames)!);
    expect(selected).toHaveLength(10);
    expect(selected.every((f) => f.detected)).toBe(true);
    // Athlete's hips move; the bystander's sit at x=0.8 throughout.
    expect(selected[0]!.image![23]![0]).toBeCloseTo(0.15, 6);
    expect(selected[9]!.image![23]![0]).toBeCloseTo(0.65, 6);
  });

  it('marks frames the chosen person is missing from as undetected, never substituting someone else', () => {
    const frames = [
      frame(0, [poseAt(0.2, 0.5), poseAt(0.8, 0.5)]),
      frame(1, [poseAt(0.8, 0.5)]),               // only the bystander here
      frame(2, [poseAt(0.22, 0.5), poseAt(0.8, 0.5)]),
    ];
    const athlete = buildTracks(frames, { maxGapFrames: 8 }).find((t) => t.pathLength > 0)!;
    const selected = framesForTrack(frames, athlete);
    expect(selected[1]!.detected).toBe(false);
    expect(selected[1]!.image).toBeUndefined();
  });

  it('preserves frame indices and timestamps', () => {
    const frames = bystanderAndAthlete(5);
    const selected = framesForTrack(frames, selectMovingTrack(frames)!);
    expect(selected.map((f) => f.frameIdx)).toEqual([0, 1, 2, 3, 4]);
    expect(selected.map((f) => f.timestampMs)).toEqual([0, 33, 66, 99, 132]);
  });
});


describe('chooseAthleteFrames', () => {
  /** One athlete, cleanly tracked, with a passer-by appearing for `intruder`
   * frames - the measured `elevate-b` shape (2 frames of 228). */
  function almostAlone(count: number, intruder: number): MultiPoseFrame[] {
    return Array.from({ length: count }, (_, i) => {
      const athlete = poseAt(0.3 + (i / count) * 0.2, 0.5);
      return frame(i, i < intruder ? [athlete, poseAt(0.9, 0.5)] : [athlete]);
    });
  }

  it('does not select when barely any frame holds a second person', () => {
    // The elevate-b regression: 2 frames of 228 triggered a selection that
    // discarded half the clip.
    const frames = almostAlone(228, 2);
    const result = chooseAthleteFrames(frames);
    expect(result.selected).toBe(false);
    expect(result.frames).toBe(frames as never);
    expect(result.retention).toBe(1);
    expect(result.multiPoseFraction).toBeCloseTo(2 / 228, 4);
  });

  it('selects when a second person is genuinely present throughout', () => {
    const frames = bystanderAndAthlete(40);
    const result = chooseAthleteFrames(frames);
    expect(result.selected).toBe(true);
    expect(result.multiPoseFraction).toBe(1);
    expect(result.frames[0]!.image![23]![0]).toBeCloseTo(0.15, 6);
  });

  it('reports retention so a caller can see what selection cost', () => {
    // The athlete is absent from the back half; the bystander is not.
    const frames = [
      ...Array.from({ length: 20 }, (_, i) => frame(i, [poseAt(0.9, 0.5), poseAt(0.2 + i * 0.01, 0.5)])),
      ...Array.from({ length: 20 }, (_, i) => frame(i + 20, [poseAt(0.9, 0.5)])),
    ];
    const result = chooseAthleteFrames(frames);
    expect(result.selected).toBe(true);
    expect(result.retention).toBeCloseTo(0.5, 2);
  });

  it('passes through when nothing was detected', () => {
    const frames: MultiPoseFrame[] = [{ frameIdx: 0, timestampMs: 0, detected: false }];
    const result = chooseAthleteFrames(frames);
    expect(result.selected).toBe(false);
    expect(result.retention).toBe(0);
  });

  it('honours a caller that wants selection on any multi-pose frame at all', () => {
    const result = chooseAthleteFrames(almostAlone(228, 2), { minMultiPoseFraction: 0 });
    expect(result.selected).toBe(true);
  });
});
