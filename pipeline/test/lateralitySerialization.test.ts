import { describe, expect, it } from 'vitest';
import { resolveLaterality, describeMargin, CONFIDENCE_MARGIN_RATIO } from '../src/laterality';
import { BASKETBALL_LATERALITY_CONFIG } from './fixtures';
import type { FrameLandmarks } from '../src/types';
import realRight from './fixtures/real-clip-free-throw-right.json';
import realBack from './fixtures/real-clip-free-throw-back.json';

/**
 * Regression coverage for issue #42. `resolveLaterality` used to encode
 * "only one limb was tracked, so the pick is maximally confident" as
 * `marginRatio: Infinity`, and "that limb was never tracked" as
 * `-Infinity`. JSON has no representation for either - `JSON.stringify`
 * silently substitutes `null` - so every consumer reading a laterality
 * result back out of an API response or a stored row saw a DIFFERENT value
 * than the pipeline computed, and `null > CONFIDENCE_MARGIN_RATIO` is
 * `false`: the maximally-confident case read as not confident at all.
 *
 * These tests round-trip through JSON deliberately. A synthetic-only test
 * would not catch it, because the bug lives at the serialization boundary
 * rather than in the math.
 */

const rightFrames = realRight as unknown as FrameLandmarks[];
const backFrames = realBack as unknown as FrameLandmarks[];

/** What every API/SSE consumer actually receives. */
function roundTrip<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

describe('laterality results survive JSON serialization', () => {
  it('a side-view clip resolves on a single limb, and says so after a round-trip', () => {
    // free-throw-right is the canonical occluded-far-arm case: the far arm
    // never clears the confidence gate, so there is no competing candidate.
    const live = resolveLaterality(rightFrames, BASKETBALL_LATERALITY_CONFIG);
    expect(live.basis).toBe('single_limb');
    expect(live.confident).toBe(true);

    const stored = roundTrip(live);
    expect(stored.basis).toBe('single_limb');
    expect(stored.confident).toBe(true);
  });

  it('no field in a resolved result becomes null through JSON', () => {
    // The specific failure mode: a value the pipeline computed turning into
    // null in transit. `leftSignal`/`rightSignal` are legitimately null when
    // a limb was never tracked, so assert they are null for the SAME reason
    // before and after rather than that they are non-null.
    for (const frames of [rightFrames, backFrames]) {
      const live = resolveLaterality(frames, BASKETBALL_LATERALITY_CONFIG);
      const stored = roundTrip(live);
      expect(stored).toEqual(live);
    }
  });

  it('no numeric field is non-finite, which is what JSON cannot carry', () => {
    for (const frames of [rightFrames, backFrames]) {
      const live = resolveLaterality(frames, BASKETBALL_LATERALITY_CONFIG) as Record<string, unknown>;
      for (const [key, value] of Object.entries(live)) {
        if (typeof value === 'number') {
          expect(Number.isFinite(value), `${key} must be finite to survive JSON`).toBe(true);
        }
      }
    }
  });

  it('the confidence decision is identical before and after a round-trip', () => {
    // This is the inversion the issue is about, stated directly: a consumer
    // deciding "should I trust this pick?" must reach the same answer whether
    // it holds the live object or one that came back from storage.
    const decide = (r: ReturnType<typeof resolveLaterality>) => {
      switch (r.basis) {
        case 'single_limb': return true;
        case 'no_evidence': return false;
        case 'both_limbs': return r.marginRatio >= CONFIDENCE_MARGIN_RATIO;
      }
    };
    for (const frames of [rightFrames, backFrames]) {
      const live = resolveLaterality(frames, BASKETBALL_LATERALITY_CONFIG);
      expect(decide(roundTrip(live))).toBe(decide(live));
      expect(decide(live)).toBe(live.confident);
    }
  });

  it('describeMargin renders every basis without leaking Infinity or NaN', () => {
    expect(describeMargin({ basis: 'both_limbs', marginRatio: 0.2399 })).toBe('margin 23.99%');
    expect(describeMargin({ basis: 'single_limb' })).toBe('only one limb tracked, no margin to compare');
    expect(describeMargin({ basis: 'no_evidence' })).toBe('neither limb tracked');
  });
});
