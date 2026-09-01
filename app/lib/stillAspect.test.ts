import { describe, expect, it } from 'vitest';
import { FALLBACK_STILL_ASPECT, stillAspect } from './stillAspect';

describe('stillAspect', () => {
  // The two shapes that actually exist in the rendered-frames bucket today,
  // measured: basketball's references are portrait, golf's are landscape.
  // A single hardcoded aspect cannot be right for both.
  it("reports golf's landscape stills as landscape", () => {
    expect(stillAspect(1280, 720)).toBeCloseTo(1.778, 3);
    expect(stillAspect(1920, 1080)).toBeCloseTo(1.778, 3);
  });

  it("reports basketball's portrait stills as portrait, matching the old hardcoded value exactly", () => {
    expect(stillAspect(720, 1280)).toBe(FALLBACK_STILL_ASPECT);
  });

  // Null, not the fallback: a still that cannot report its size must leave a
  // pair at whatever aspect the other still already established, rather than
  // yanking it back to portrait.
  it('returns null for dimensions it cannot use', () => {
    expect(stillAspect(undefined, undefined)).toBeNull();
    expect(stillAspect(null, null)).toBeNull();
    expect(stillAspect(1280, 0)).toBeNull();
    expect(stillAspect(0, 720)).toBeNull();
    expect(stillAspect(-1280, 720)).toBeNull();
    expect(stillAspect(Number.NaN, 720)).toBeNull();
    expect(stillAspect(Number.POSITIVE_INFINITY, 720)).toBeNull();
  });
});
