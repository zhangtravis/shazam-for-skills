import { describe, expect, it } from 'vitest';
import { buildToleranceProfile } from '../src/diff';
import { analyzeReferenceClip } from '../src/analyzeReferenceClip';
import { BASKETBALL_LATERALITY_CONFIG, TEST_TOLERANCES } from './fixtures';
import type { FrameLandmarks } from '../src/types';
import realRight from './fixtures/real-clip-free-throw-right.json';
import realRight2 from './fixtures/real-clip-free-throw-right2.json';
import realWomanRight from './fixtures/real-clip-free-throw-woman-right.json';

/** The three SIDE-VIEW fixtures only. The back-view clip is deliberately
 * excluded: pooling camera angles is its own bug (issue #40) and would
 * contaminate what this test is measuring. */
const sideViewFrames = [realRight, realRight2, realWomanRight] as unknown as FrameLandmarks[][];

describe('band confidence on real clips', () => {
  const metrics = sideViewFrames.map(
    (frames) => analyzeReferenceClip(frames, BASKETBALL_LATERALITY_CONFIG).metrics,
  );
  const profile = buildToleranceProfile(metrics, TEST_TOLERANCES);

  it('rates elbowFlare confident - the three clips agree to within ~3 degrees', () => {
    expect(profile.elbowFlare.confidence).toBe('ok');
  });

  it('rates elbowAngle confident now that #41 is fixed - the clips agree within its ceiling', () => {
    // This assertion INVERTED when #41 landed, exactly as its previous
    // incarnation predicted it would. Before the fix, right2's setup collapsed
    // onto dip and read the setup elbow at 158.6 degrees, which alone drove the
    // SD to 33.1 against a ceiling of 25 and forced this band to 'low'. Widening
    // the phase-detection smoothing window (keyEvents.ts SMOOTHING_WINDOW) put
    // right2's setup on a real stance frame and the SD fell to ~11.
    expect(profile.elbowAngle.confidence).toBe('ok');
    // Keep teeth on the number, not just the label: 'ok' means the half-width
    // stayed inside elbowAngle's ceiling of 25 degrees. A future regression
    // that re-widens the band would flip the label, but this catches one that
    // merely creeps toward the edge.
    const [low, high] = profile.elbowAngle.range;
    expect((high - low) / 2).toBeLessThan(TEST_TOLERANCES.elbowAngle.ceiling);
  });

  it('rates three of the remaining four metrics confident, and followThroughHold right at its ceiling', () => {
    expect(profile.kneeBend.confidence).toBe('ok');
    expect(profile.stanceWidthRatio.confidence).toBe('ok');
    expect(profile.releaseElbowExtension.confidence).toBe('ok');
    // Re-pinned against a corrected free-throw-woman-right fixture (the
    // checked-in one had drifted from the current extractor - see ADR
    // 0015's laterality follow-up). Half-width lands exactly at the 0.35s
    // ceiling, reading 'low' rather than 'ok' - a real three-clip band is
    // this tight, not a regression to chase.
    expect(profile.followThroughHold.confidence).toBe('low');
  });
});
