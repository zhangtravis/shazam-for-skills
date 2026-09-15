import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { analyzeAttempt } from '../src/analyzeAttempt';
import { analyzeReferenceClip } from '../src/analyzeReferenceClip';
import { buildToleranceProfile } from '../src/diff';
import { BASKETBALL_LATERALITY_CONFIG, TEST_TOLERANCES } from './fixtures';
import type { FrameLandmarks } from '../src/types';
import realRight from './fixtures/real-clip-free-throw-right.json';
import realBack from './fixtures/real-clip-free-throw-back.json';
import realRight2 from './fixtures/real-clip-free-throw-right2.json';
import realWomanRight from './fixtures/real-clip-free-throw-woman-right.json';

const rightFrames = realRight as unknown as FrameLandmarks[];
const backFrames = realBack as unknown as FrameLandmarks[];
const right2Frames = realRight2 as unknown as FrameLandmarks[];
const womanRightFrames = realWomanRight as unknown as FrameLandmarks[];

function referenceMetrics(frames: FrameLandmarks[]) {
  return analyzeReferenceClip(frames, BASKETBALL_LATERALITY_CONFIG).metrics;
}

function loadSkillForTest(id: string) {
  // pipeline/ must stay pure, so the package itself never reads disk - but a
  // TEST may, and reading the real skill file is the point: a hand-written
  // copy here could drift from content/skills/ without anything noticing.
  return JSON.parse(readFileSync(new URL(`../../content/skills/${id}.json`, import.meta.url), 'utf8'));
}

describe('analyzeAttempt - regression anchors on real captured data', () => {
  it('diffing a clip against a single-clip profile built from itself produces an exact, zero-delta in-band match for every metric', () => {
    // A single-clip reference band is centred on the clip's own value with
    // the declared tolerance as its half-width - self-comparison against it
    // is a precise, deterministic anchor: since analyzeAttempt and
    // analyzeReferenceClip share the same extraction/metric code, the
    // user value must exactly equal the band mean.
    const profile = buildToleranceProfile([referenceMetrics(rightFrames)], TEST_TOLERANCES);
    const result = analyzeAttempt(rightFrames, profile, BASKETBALL_LATERALITY_CONFIG);
    expect(result.valid).toBe(true);
    if (!result.valid) return;
    for (const [name, d] of Object.entries(result.diffs)) {
      expect(d.deltaFromMean, name).toBeCloseTo(0, 9);
      expect(d.inBand, name).toBe(true);
    }
  });

  it('a contributing clip falls in-band except where the ceiling capped that metric', () => {
    // Was "always in-band, by construction" - true only while the band was a
    // raw [min,max] range. A capped half-width means a contributing outlier
    // can now sit outside the band it helped build, which is what the cap is
    // FOR. elbowFlare is exactly that case: right=59.3 vs back=9.6 (a
    // cross-view pool - see #40) leaves the clip 24.9 from the mean against a
    // ceiling of 12.
    const profile = buildToleranceProfile(
      [referenceMetrics(rightFrames), referenceMetrics(backFrames)],
      TEST_TOLERANCES,
    );
    const result = analyzeAttempt(rightFrames, profile, BASKETBALL_LATERALITY_CONFIG);
    expect(result.valid).toBe(true);
    if (!result.valid) return;
    for (const [name, d] of Object.entries(result.diffs)) {
      expect(d.inBand, name).toBe(name !== 'elbowFlare');
    }
  });

  it('passes free-throw-right2 through validity and flags it against a single-clip free-throw-right band - a different shooter with a different form, not #41 (fixed; see keyEvents.test.ts)', () => {
    // free-throw-right2 is a real, cleanly-tracked shot (144/144 frames) with
    // a visibly different form from free-throw-right - diffing it against a
    // band built from `right` alone should and does flag most metrics.
    // elbowFlare is the one exception: both shooters happen to release with
    // a similar flare, so it lands in-band - that's a real agreement, not a
    // gate malfunction.
    const profile = buildToleranceProfile([referenceMetrics(rightFrames)], TEST_TOLERANCES);
    const result = analyzeAttempt(right2Frames, profile, BASKETBALL_LATERALITY_CONFIG);
    expect(result.valid).toBe(true);
    if (!result.valid) return;
    for (const [name, d] of Object.entries(result.diffs)) {
      expect(d.inBand, name).toBe(name === 'elbowFlare');
    }
  });

  it('rejects empty input without crashing', () => {
    const profile = buildToleranceProfile([referenceMetrics(rightFrames)], TEST_TOLERANCES);
    const result = analyzeAttempt([], profile, BASKETBALL_LATERALITY_CONFIG);
    expect(result.valid).toBe(false);
    if (result.valid) return;
    expect(result.validity.failure).toBe('no_frames');
  });

  it('reports a finite canonical yaw, computed the same way analyzeReferenceClip does', () => {
    const profile = buildToleranceProfile([referenceMetrics(rightFrames)], TEST_TOLERANCES);
    const result = analyzeAttempt(rightFrames, profile, BASKETBALL_LATERALITY_CONFIG);
    expect(result.valid).toBe(true);
    if (!result.valid) return;
    expect(result.canonicalYawDegrees).toBe(analyzeReferenceClip(rightFrames, BASKETBALL_LATERALITY_CONFIG).canonicalYawDegrees);
  });

  it('abstains on free-throw-woman-right rather than confidently picking a side (root-caused via the on-device parity experiment - see ondevice-parity-findings.md "Case 1")', () => {
    // This used to be "flags an out-of-band metric... free-throw-woman-right
    // has a decisive excursion margin (~1.1%)". That 1.1% was noise-inflated
    // confidence, not a real signal: the camera pans away after release, and
    // MediaPipe keeps returning isolated plausible-looking detections on the
    // empty background that get folded into the excursion computation.
    // Trimmed to `longestLateralitySegment`'s clean frames, this clip's TRUE
    // margin is ~0.2% - thinner than free-throw-back's, and CONFIDENCE_MARGIN_RATIO
    // was raised from 1% to 5% specifically because a margin this thin
    // independently flipped sides between Python and iOS extraction of the
    // SAME clip (see laterality.ts's own doc comment). Abstaining here,
    // consistently across extractors, is the fix - not a regression.
    const profile = buildToleranceProfile([referenceMetrics(rightFrames)], TEST_TOLERANCES);
    const result = analyzeAttempt(womanRightFrames, profile, BASKETBALL_LATERALITY_CONFIG);
    expect(result.valid).toBe(false);
    if (result.valid) return;
    expect(result.validity.failure).toBe('ambiguous_laterality');
  });

  it('abstains on free-throw-back rather than confidently picking a side (~0.5% excursion margin - the real clip that motivated CONFIDENCE_MARGIN_RATIO, see docs/PIPELINE.md §4.2)', () => {
    // This is the honest limit of excursion-as-signal: on a well-formed
    // two-handed motion, both arms travel together until release, so their
    // bounding boxes are nearly identical by construction. Locking this in
    // as a regression anchor, not just a laterality.ts unit test, so a
    // future change to analyzeAttempt's gate ordering can't silently start
    // diffing this clip against a side it isn't actually confident about.
    const profile = buildToleranceProfile([referenceMetrics(rightFrames)], TEST_TOLERANCES);
    const result = analyzeAttempt(backFrames, profile, BASKETBALL_LATERALITY_CONFIG);
    expect(result.valid).toBe(false);
    if (result.valid) return;
    expect(result.validity.failure).toBe('ambiguous_laterality');
  });

  it('passing the real basketball skill does not throw and produces the same release metrics as the no-skill path (armRaiseSignal "wristY" matches the real frameSignals, not the pre-Task-5 default "wristYImage")', () => {
    const skill = loadSkillForTest('basketball-free-throw');
    const profile = buildToleranceProfile([referenceMetrics(rightFrames)], TEST_TOLERANCES);
    const withoutSkill = analyzeAttempt(rightFrames, profile, BASKETBALL_LATERALITY_CONFIG);
    const withSkill = analyzeAttempt(rightFrames, profile, BASKETBALL_LATERALITY_CONFIG, skill);
    expect(withoutSkill.valid).toBe(true);
    expect(withSkill.valid).toBe(true);
    if (!withoutSkill.valid || !withSkill.valid) return;
    // setup/dip legitimately differ (shot.ts in the skill, the old chain in
    // the protected defaults); everything read at release must not.
    for (const name of ['elbowFlare', 'releaseElbowExtension', 'followThroughHold']) {
      expect(withSkill.metrics[name]).toEqual(withoutSkill.metrics[name]);
    }
  });

  it('a skill with no validity.armRaiseSignal declared skips the arm-raise gate entirely, rather than throwing or hardcoding basketball\'s name', () => {
    const skill = loadSkillForTest('basketball-free-throw');
    const { validity: _unused, ...skillWithoutArmRaiseSignal } = skill;
    const profile = buildToleranceProfile([referenceMetrics(rightFrames)], TEST_TOLERANCES);
    const result = analyzeAttempt(rightFrames, profile, BASKETBALL_LATERALITY_CONFIG, skillWithoutArmRaiseSignal);
    expect(result.valid).toBe(true);
  });
});
