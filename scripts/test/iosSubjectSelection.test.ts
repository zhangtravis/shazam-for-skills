import { describe, expect, it } from 'vitest';
import type { Landmark, MultiPoseFrame } from 'pipeline';
import { selectAthleteFrames } from '../iosExtraction';

/** A pose whose hips sit at (x, y) - only landmarks 23/24 are read. */
function pose(x: number, y: number) {
  const image = Array.from({ length: 33 }, () => [0, 0, 0, 1]) as Landmark[];
  image[23] = [x, y, 0, 1];
  image[24] = [x, y, 0, 1];
  return { image, world: Array.from({ length: 33 }, () => [0, 0, 0]) };
}

function multiFrame(frameIdx: number, poses: ReturnType<typeof pose>[]): MultiPoseFrame {
  return {
    frameIdx,
    timestampMs: frameIdx * 33,
    detected: poses.length > 0,
    image: poses[0]?.image,
    world: poses[0]?.world,
    poses: poses.length > 1 ? poses : undefined,
  };
}

/** What the Swift harness emits for a clip with a stationary bystander first
 * and the athlete second - the order MediaPipe happens to return, which is
 * exactly why `image`/`world` (always pose 0) is the wrong person here. */
function bystanderFirst(count = 40): MultiPoseFrame[] {
  return Array.from({ length: count }, (_, i) => {
    const t = i / (count - 1);
    return multiFrame(i, [pose(0.85, 0.5), pose(0.15 + t * 0.5, 0.6 - Math.sin(t * Math.PI) * 0.2)]);
  });
}

function parsed(frames: MultiPoseFrame[]) {
  return { frames: frames.map((f) => ({ ...f, poses: undefined })) as never, multiPoseFrames: frames };
}

describe('selectAthleteFrames', () => {
  it('replaces the arbitrary first pose with the person who moves', () => {
    const frames = bystanderFirst();
    const chosen = selectAthleteFrames(parsed(frames));
    // Pose 0 - what a single-pose extraction would have returned - never moves.
    expect(frames[0]!.image![23]![0]).toBeCloseTo(0.85, 6);
    expect(chosen[0]!.image![23]![0]).toBeCloseTo(0.15, 6);
    expect(chosen[39]!.image![23]![0]).toBeCloseTo(0.65, 6);
  });

  it('passes a single-person extraction through untouched', () => {
    // No frame offers a choice, so nothing is selected and the frames the
    // parser produced are returned as they are - a clip shot alone behaves
    // exactly as it did before multi-pose existed.
    const frames = Array.from({ length: 10 }, (_, i) => multiFrame(i, [pose(0.4 + i * 0.01, 0.5)]));
    const input = parsed(frames);
    expect(selectAthleteFrames(input)).toBe(input.frames);
  });

  it('reports what it did, so an ingest log says which person was kept', () => {
    const lines: string[] = [];
    selectAthleteFrames(parsed(bystanderFirst()), (line) => lines.push(line));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/held more than one person/);
    expect(lines[0]).toMatch(/40\/40 frames/);
  });

  it('says nothing when there was no choice to make', () => {
    const lines: string[] = [];
    const frames = Array.from({ length: 5 }, (_, i) => multiFrame(i, [pose(0.4, 0.5)]));
    selectAthleteFrames(parsed(frames), (line) => lines.push(line));
    expect(lines).toEqual([]);
  });

  it('falls back to the parsed frames when nothing was detected anywhere', () => {
    const frames: MultiPoseFrame[] = [{ frameIdx: 0, timestampMs: 0, detected: false }];
    const input = parsed(frames);
    expect(selectAthleteFrames(input)).toBe(input.frames);
  });
});
