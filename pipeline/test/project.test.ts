import { describe, expect, it } from 'vitest';
import { projectLandmark } from '../src/project';

describe('projectLandmark', () => {
  it('maps the centre to the centre when the aspects match', () => {
    // container 200x100 is aspect 2; image aspect 2 fills it exactly.
    expect(projectLandmark([0.5, 0.5], { width: 200, height: 100 }, 2)).toEqual({ x: 100, y: 50 });
  });

  it('letterboxes vertically when the image is wider than the container', () => {
    // image aspect 2 inside a 100x100 box paints 100x50, offset 25 from the top.
    expect(projectLandmark([0, 0], { width: 100, height: 100 }, 2)).toEqual({ x: 0, y: 25 });
    expect(projectLandmark([1, 1], { width: 100, height: 100 }, 2)).toEqual({ x: 100, y: 75 });
  });

  it('pillarboxes horizontally when the image is taller than the container', () => {
    // image aspect 0.5 inside a 100x100 box paints 50x100, offset 25 from the left.
    expect(projectLandmark([0, 0], { width: 100, height: 100 }, 0.5)).toEqual({ x: 25, y: 0 });
    expect(projectLandmark([1, 1], { width: 100, height: 100 }, 0.5)).toEqual({ x: 75, y: 100 });
  });

  it('returns the origin for a zero-size container rather than NaN', () => {
    // onLayout fires with 0x0 on the first pass; NaN here would position the
    // ring off-screen with no error anywhere.
    expect(projectLandmark([0.5, 0.5], { width: 0, height: 0 }, 2)).toEqual({ x: 0, y: 0 });
  });

  it('returns the origin for a non-finite aspect rather than NaN', () => {
    expect(projectLandmark([0.5, 0.5], { width: 100, height: 100 }, 0)).toEqual({ x: 0, y: 0 });
  });
});
