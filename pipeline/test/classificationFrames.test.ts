import { describe, expect, it } from 'vitest';
import { classificationFrames } from '../src/renderable';
import type { FrameLandmarks } from '../src/types';

const frame = (i: number, detected: boolean): FrameLandmarks =>
  ({ frameIdx: i, timestampMs: i * 33, detected, image: detected ? [] : null, world: detected ? [] : null }) as unknown as FrameLandmarks;

// These are the frames the app sends to ask what movement a clip shows,
// before any skill is chosen for it - see coach/src/classify.ts for the
// measurement behind sampling them evenly.
describe('classificationFrames', () => {
  it('spreads the frames across the clip, in time order', () => {
    const picked = classificationFrames(Array.from({ length: 100 }, (_, i) => frame(i, true)));
    expect(picked).toEqual([20, 40, 60, 80]);
  });

  it('only ever picks frames with a detected person', () => {
    // Nobody in shot for the first half: every pick must come from the rest.
    const clip = Array.from({ length: 100 }, (_, i) => frame(i, i >= 50));
    const picked = classificationFrames(clip);
    expect(picked.every((i) => clip[i]!.detected)).toBe(true);
    expect(picked.length).toBe(4);
  });

  it('never repeats a frame or runs off the end of a very short clip', () => {
    const picked = classificationFrames([frame(0, true), frame(1, true)]);
    expect(new Set(picked).size).toBe(picked.length);
    expect(Math.max(...picked)).toBeLessThanOrEqual(1);
  });

  it('returns nothing when nobody was detected', () => {
    expect(classificationFrames([frame(0, false), frame(1, false)])).toEqual([]);
  });
});
