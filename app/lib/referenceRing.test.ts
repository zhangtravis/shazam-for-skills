import { describe, expect, it, vi } from 'vitest';
import { LEFT_HIP, RIGHT_HIP } from 'pipeline';
import { REFERENCE_RING_SIZE, referenceRingPosition } from './referenceRing';

const CONTAINER = { width: 200, height: 100 };
const ASPECT = 2; // matches the container, so no letterboxing

function landmarksWith(index: number, x: number, y: number): Array<[number, number]> {
  const all: Array<[number, number]> = Array.from({ length: 33 }, () => [0, 0]);
  all[index] = [x, y];
  return all;
}

describe('referenceRingPosition', () => {
  it('centres the ring on the joint, offset by half its own size', () => {
    const pos = referenceRingPosition(landmarksWith(RIGHT_HIP, 0.5, 0.5), 'hip', 'right', CONTAINER, ASPECT);
    expect(pos).toEqual({ left: 100 - REFERENCE_RING_SIZE / 2, top: 50 - REFERENCE_RING_SIZE / 2 });
  });

  it('resolves the left landmark for a left-sided clip', () => {
    const marks = landmarksWith(LEFT_HIP, 0.25, 0.5);
    expect(referenceRingPosition(marks, 'hip', 'left', CONTAINER, ASPECT)!.left)
      .toBe(50 - REFERENCE_RING_SIZE / 2);
  });

  it('returns null when no joint was flagged', () => {
    expect(referenceRingPosition(landmarksWith(RIGHT_HIP, 0.5, 0.5), null, 'right', CONTAINER, ASPECT)).toBeNull();
  });

  it('returns null when the landmarks were not loaded', () => {
    expect(referenceRingPosition(null, 'hip', 'right', CONTAINER, ASPECT)).toBeNull();
  });

  it('warns and returns null for a joint it cannot place, rather than throwing', () => {
    // buildOverlayPlan throws on this because it is the source of truth for
    // an overlay's contents. Here the reference still is already correct
    // without the ring, so a missing mapping must not take the card down.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(referenceRingPosition(landmarksWith(RIGHT_HIP, 0.5, 0.5), 'earlobe', 'right', CONTAINER, ASPECT)).toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('earlobe'));
    warn.mockRestore();
  });

  it('returns null when the landmark array is too short to hold that joint', () => {
    expect(referenceRingPosition([[0.5, 0.5]], 'hip', 'right', CONTAINER, ASPECT)).toBeNull();
  });

  it('defaults a null side to the right-hand landmark', () => {
    // Only RIGHT_HIP is nonzero, so this only passes if the null-side branch
    // truly resolves the right landmark - both shipped skills are
    // right-handed-only for v1, and `side === 'left' ? pair[0] : pair[1]`
    // was deliberately chosen over `side === 'right' ? pair[1] : pair[0]`
    // because the two forms diverge only when side is null. See the doc
    // comment on referenceRingPosition.
    const marks = landmarksWith(RIGHT_HIP, 0.5, 0.5);
    expect(referenceRingPosition(marks, 'hip', null, CONTAINER, ASPECT)).toEqual({
      left: 100 - REFERENCE_RING_SIZE / 2,
      top: 50 - REFERENCE_RING_SIZE / 2,
    });
  });

  it('places the ring inside a framed (cropped) still, not the letterboxed whole', () => {
    const crop = { x: 0.25, y: 0.25, width: 0.5, height: 0.5 };
    const pos = referenceRingPosition(landmarksWith(RIGHT_HIP, 0.5, 0.5), 'hip', 'right', CONTAINER, ASPECT, crop);
    expect(pos).toEqual({ left: 100 - REFERENCE_RING_SIZE / 2, top: 50 - REFERENCE_RING_SIZE / 2 });
  });

  it('draws no ring when the joint falls outside the framed window', () => {
    const crop = { x: 0.6, y: 0.6, width: 0.3, height: 0.3 };
    expect(referenceRingPosition(landmarksWith(RIGHT_HIP, 0.5, 0.5), 'hip', 'right', CONTAINER, ASPECT, crop)).toBeNull();
  });
});
