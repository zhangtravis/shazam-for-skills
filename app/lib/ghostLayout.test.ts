import { describe, expect, it } from 'vitest';
import { containRect, focusJointIndex, segmentStyle, toScreen } from './ghostLayout';

describe('containRect', () => {
  it('letterboxes a landscape video in a portrait box', () =>
    expect(containRect({ width: 300, height: 400 }, 16 / 9)).toEqual({ x: 0, y: (400 - 300 * 9 / 16) / 2, width: 300, height: 300 * 9 / 16 }));
  it('pillarboxes a portrait video in a square box', () =>
    expect(containRect({ width: 400, height: 400 }, 9 / 16)).toEqual({ x: (400 - 400 * 9 / 16) / 2, y: 0, width: 400 * 9 / 16, height: 400 }));
});

describe('toScreen', () => {
  it('maps normalized coords into the content rect', () =>
    expect(toScreen([0.5, 1], { x: 10, y: 20, width: 100, height: 200 })).toEqual([60, 220]));
});

describe('segmentStyle', () => {
  it('centres a horizontal bar on its midpoint with no rotation', () => {
    const s = segmentStyle([0, 10], [100, 10], 4);
    expect(s).toEqual({ left: 0, top: 8, width: 100, height: 4, transform: [{ rotate: '0deg' }] });
  });
  it('rotates a vertical bar 90 degrees about its centre', () => {
    const s = segmentStyle([50, 0], [50, 100], 2);
    expect(s.width).toBeCloseTo(100);
    expect(s.left).toBeCloseTo(0);   // midpoint x 50 minus half length 50
    expect(s.top).toBeCloseTo(49);   // midpoint y 50 minus half thickness 1
    expect(s.transform[0].rotate).toBe('90deg');
  });
});

describe('focusJointIndex', () => {
  it('picks the athlete side of a joint pair', () => {
    expect(focusJointIndex('elbow', 'right')).toBe(14);
    expect(focusJointIndex('elbow', 'left')).toBe(13);
  });
  it('is null without a joint or a side', () => {
    expect(focusJointIndex(null, 'right')).toBeNull();
    expect(focusJointIndex('elbow', null)).toBeNull();
  });
});
