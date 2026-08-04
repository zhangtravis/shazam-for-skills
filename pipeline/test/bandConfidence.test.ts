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

  it('rates elbowAngle low confidence - the clips disagree past its ceiling', () => {
    // TRIPWIRE: this assertion INVERTS when issue #41 is fixed. right2's
    // phase detection returns setup === dip and reads the setup elbow at
    // 158.6 degrees instead of ~85, which alone drives the SD to 33 against a
    // ceiling of 25. When #41 lands the SD drops to ~10 and this becomes
    // 'ok' - change the expectation then, do not delete the test.
    expect(profile.elbowAngle.confidence).toBe('low');
  });

  it('rates the remaining four metrics confident - all agree comfortably within their ceilings', () => {
    expect(profile.kneeBend.confidence).toBe('ok');
    expect(profile.stanceWidthRatio.confidence).toBe('ok');
    expect(profile.releaseElbowExtension.confidence).toBe('ok');
    expect(profile.followThroughHold.confidence).toBe('ok');
  });
});
