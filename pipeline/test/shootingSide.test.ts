import { describe, expect, it } from 'vitest';
import { pickShootingSide } from '../src/shootingSide';
import { makeImageLandmarks } from './fixtures';
import * as L from '../src/landmarks';
import type { FrameLandmarks } from '../src/types';
import realRight from './fixtures/real-clip-free-throw-right.json';
import realBack from './fixtures/real-clip-free-throw-back.json';

function frameWithWristVisibility(leftVisibility: number, rightVisibility: number): FrameLandmarks {
  return {
    frameIdx: 0,
    timestampMs: 0,
    detected: true,
    image: makeImageLandmarks({ [L.LEFT_WRIST]: [0, 0, 0, leftVisibility], [L.RIGHT_WRIST]: [0, 0, 0, rightVisibility] }),
  };
}

describe('pickShootingSide', () => {
  it('picks right when the right wrist is consistently more visible', () => {
    const frames = [frameWithWristVisibility(0.2, 0.9), frameWithWristVisibility(0.3, 0.8)];
    const result = pickShootingSide(frames);
    expect(result.side).toBe('right');
    expect(result.rightVisibility).toBeCloseTo(0.85, 5);
    expect(result.leftVisibility).toBeCloseTo(0.25, 5);
  });

  it('picks left when the left wrist is consistently more visible', () => {
    const frames = [frameWithWristVisibility(0.9, 0.2)];
    expect(pickShootingSide(frames).side).toBe('left');
  });

  it('breaks an exact tie toward right (documented, not incidental, behavior)', () => {
    const frames = [frameWithWristVisibility(0.5, 0.5)];
    expect(pickShootingSide(frames).side).toBe('right');
  });

  it('averages across frames and ignores undetected ones', () => {
    const frames: FrameLandmarks[] = [
      frameWithWristVisibility(0.1, 1.0),
      { frameIdx: 1, timestampMs: 0, detected: false },
      frameWithWristVisibility(0.1, 1.0),
    ];
    const result = pickShootingSide(frames);
    expect(result.side).toBe('right');
    expect(result.rightVisibility).toBeCloseTo(1.0, 5);
    expect(result.leftVisibility).toBeCloseTo(0.1, 5);
  });

  it('does not throw when nothing is detected (degenerate 0/0 case: NaN >= NaN is false, so side falls to "left")', () => {
    const frames: FrameLandmarks[] = [{ frameIdx: 0, timestampMs: 0, detected: false }];
    expect(() => pickShootingSide(frames)).not.toThrow();
    const result = pickShootingSide(frames);
    expect(Number.isNaN(result.rightVisibility)).toBe(true);
    expect(Number.isNaN(result.leftVisibility)).toBe(true);
    expect(result.side).toBe('left');
  });

  it('regression anchor: both real captured free-throw clips are right-handed shooters', () => {
    expect(pickShootingSide(realRight as unknown as FrameLandmarks[]).side).toBe('right');
    expect(pickShootingSide(realBack as unknown as FrameLandmarks[]).side).toBe('right');
  });
});
