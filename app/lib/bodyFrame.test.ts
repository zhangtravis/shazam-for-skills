import { describe, expect, it } from 'vitest';
import { bodyCropRect, cropImageStyle, framingScale, pairFramingScale, pairStillSize, PAIR_ASPECT, projectIntoCrop } from './bodyFrame';

/** A standing body: head at `top`, feet at `bottom`, arms `halfWidth` either
 * side of `cx`. Enough landmarks to have a real box. */
function body(cx: number, top: number, bottom: number, halfWidth: number): Array<[number, number]> {
  return [[cx, top], [cx - halfWidth, (top + bottom) / 2], [cx + halfWidth, (top + bottom) / 2], [cx - 0.01, bottom], [cx + 0.01, bottom]];
}

/** On-screen body height (points) when a crop is shown in a box `boxHeight` tall. */
function shownBodyHeight(landmarks: Array<[number, number]>, imageAspect: number, boxHeight: number, scale?: number | null): number {
  const crop = bodyCropRect(landmarks, imageAspect, PAIR_ASPECT, scale)!;
  const ys = landmarks.map(([, y]) => y);
  return ((Math.max(...ys) - Math.min(...ys)) / crop.height) * boxHeight;
}

describe('bodyCropRect', () => {
  it('shows a small athlete in a 4K portrait phone clip at the same height as a landscape broadcast reference', () => {
    // Real proportions from the forehand test clips: the athlete spans ~20%
    // of a 9:16 frame; Alcaraz spans ~35% of a 16:9 frame.
    const phone = body(0.4, 0.62, 0.82, 0.08);
    const broadcast = body(0.3, 0.45, 0.8, 0.04);
    const scale = pairFramingScale(framingScale(phone, 9 / 16), framingScale(broadcast, 16 / 9));
    const you = shownBodyHeight(phone, 9 / 16, 400, scale);
    const reference = shownBodyHeight(broadcast, 16 / 9, 400, scale);
    expect(Math.abs(you - reference) / reference).toBeLessThan(0.02);
    // And the body fills over half the box, where shown whole it filled a fifth.
    expect(you).toBeGreaterThan(400 * 0.55);
  });

  it('keeps the window at the box aspect in pixels, so the image is never stretched', () => {
    const imageAspect = 9 / 16;
    const crop = bodyCropRect(body(0.5, 0.4, 0.7, 0.1), imageAspect)!;
    expect((crop.width * imageAspect) / crop.height).toBeCloseTo(PAIR_ASPECT, 6);
  });

  it('widens the window for an outstretched arm rather than cutting the racket side off', () => {
    const narrow = bodyCropRect(body(0.5, 0.4, 0.7, 0.02), 1)!;
    const wide = bodyCropRect(body(0.5, 0.4, 0.7, 0.2), 1)!;
    expect(wide.width).toBeGreaterThan(narrow.width);
    expect(wide.x).toBeLessThan(0.3);
    expect(wide.x + wide.width).toBeGreaterThan(0.7);
  });

  it('stays inside the image when the athlete stands at an edge', () => {
    const crop = bodyCropRect(body(0.03, 0.5, 0.95, 0.02), 16 / 9)!;
    expect(crop.x).toBeGreaterThanOrEqual(0);
    expect(crop.y).toBeGreaterThanOrEqual(0);
    expect(crop.x + crop.width).toBeLessThanOrEqual(1 + 1e-9);
    expect(crop.y + crop.height).toBeLessThanOrEqual(1 + 1e-9);
  });

  it('falls back to the largest fitting window when the athlete fills the frame', () => {
    const crop = bodyCropRect(body(0.5, 0.02, 0.98, 0.3), 9 / 16)!;
    expect(crop.height).toBeLessThanOrEqual(1);
    expect(crop.width).toBeLessThanOrEqual(1 + 1e-9);
  });

  it('ignores a landmark MediaPipe placed far off-frame instead of framing toward it', () => {
    const withGhost: Array<[number, number]> = [...body(0.5, 0.4, 0.7, 0.05), [3.2, -1.4]];
    expect(bodyCropRect(withGhost, 1)).toEqual(bodyCropRect(body(0.5, 0.4, 0.7, 0.05), 1));
  });

  it('returns null - show the whole still - when there is no body to frame', () => {
    expect(bodyCropRect(null, 1)).toBeNull();
    expect(bodyCropRect([], 1)).toBeNull();
    expect(bodyCropRect([[0.5, 0.5]], 1)).toBeNull();
    expect(bodyCropRect([[0.5, 0.5], [0.51, 0.51]], 1)).toBeNull();
    expect(bodyCropRect(body(0.5, 0.4, 0.7, 0.1), 0)).toBeNull();
    expect(bodyCropRect([[NaN, 0.2], [0.5, NaN]], 1)).toBeNull();
  });
});

describe('pairFramingScale', () => {
  it('takes the larger scale so the wider body still fits', () => {
    expect(pairFramingScale(1.4, 1.9)).toBe(1.9);
  });
  it('uses the one side it has when the other has no body', () => {
    expect(pairFramingScale(null, 1.5)).toBe(1.5);
    expect(pairFramingScale(1.5, null)).toBe(1.5);
    expect(pairFramingScale(null, null)).toBeNull();
  });
  it('never crops tighter than a body needs, even if asked to', () => {
    const tight = bodyCropRect(body(0.5, 0.4, 0.7, 0.1), 1, PAIR_ASPECT, 0.5)!;
    const own = bodyCropRect(body(0.5, 0.4, 0.7, 0.1), 1)!;
    expect(tight).toEqual(own);
  });
});

describe('projectIntoCrop / cropImageStyle', () => {
  // A 3:4 window of a 9:16 image: width 0.5 of 0.5625 = 0.28125, height 0.375.
  const imageAspect = 9 / 16;
  const crop = { x: 0.25, y: 0.5, width: 0.5, height: 0.28125 / 0.75 };
  const box = { width: 300, height: 400 };

  it('fills a box of the crop aspect exactly, window corner on box corner', () => {
    const style = cropImageStyle(crop, box, imageAspect);
    expect(style.left + crop.x * style.width).toBeCloseTo(0);
    expect(style.top + crop.y * style.height).toBeCloseTo(0);
    expect(crop.width * style.width).toBeCloseTo(300);
    expect(crop.height * style.height).toBeCloseTo(400);
  });

  it('never stretches: the drawn image keeps its own aspect whatever the box', () => {
    // The phone case: a box that is NOT the crop's aspect.
    for (const odd of [{ width: 390, height: 520 }, { width: 390, height: 300 }, { width: 143, height: 400 }]) {
      const style = cropImageStyle(crop, odd, imageAspect);
      expect(style.width / style.height).toBeCloseTo(imageAspect, 6);
      // Covered, not letterboxed: the image reaches every edge of the box.
      expect(style.left).toBeLessThanOrEqual(1e-9);
      expect(style.top).toBeLessThanOrEqual(1e-9);
      expect(style.left + style.width).toBeGreaterThanOrEqual(odd.width - 1e-9);
      expect(style.top + style.height).toBeGreaterThanOrEqual(odd.height - 1e-9);
    }
  });

  it('places a joint through the same transform the image is drawn with', () => {
    const point: [number, number] = [0.5, 0.6];
    for (const b of [box, { width: 390, height: 300 }]) {
      const style = cropImageStyle(crop, b, imageAspect);
      expect(projectIntoCrop(point, crop, b, imageAspect)).toEqual({ x: style.left + point[0] * style.width, y: style.top + point[1] * style.height });
    }
  });

  it('returns null for a point outside the box', () => {
    expect(projectIntoCrop([0.05, 0.6], crop, box, imageAspect)).toBeNull();
  });
});

describe('pairStillSize', () => {
  it('splits the measured row in two at 3:4 - what a 294pt phone card must get', () => {
    expect(pairStillSize(294, 8)).toEqual({ width: 143, height: 143 / 0.75 });
  });
  it('is null until the row has been measured', () => {
    expect(pairStillSize(0, 8)).toBeNull();
    expect(pairStillSize(8, 8)).toBeNull();
  });
});
