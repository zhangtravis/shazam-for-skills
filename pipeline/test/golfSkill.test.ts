import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { analyzeReferenceClip } from '../src/analyzeReferenceClip';
import { classifyCameraView, computeCameraOrientation, orientationToYawDegrees } from '../src/cameraAngle';
import type { FrameLandmarks, LateralityConfig } from '../src/types';
import rory from './fixtures/real-clip-golf-dtl-rory.json';
import slowmo from './fixtures/real-clip-golf-dtl-slowmo.json';
import ee07cc from './fixtures/real-clip-golf-dtl-ee07cc.json';

const golf = JSON.parse(readFileSync(new URL('../../content/skills/golf-iron-swing.json', import.meta.url), 'utf8'));
const frames = (f: any) => f.results as unknown as FrameLandmarks[];

describe('golf-iron-swing on real down-the-line clips', () => {
  // Ground truth read off the smoothed hand-height trace by hand, 2026-08-25.
  // Tolerances are +/-12 frames: phase detection is allowed to disagree with a
  // human eye by ~0.4s on a 4s swing, but not to land on a different event.
  //
  // slow motion's address and finish were re-read 2026-09-14 when golf moved to
  // the swing.ts detector, because the trace reading was wrong there and no
  // source video exists for this fixture. Rendering the skeleton alone at the
  // candidate frames: 60, 69 and 84 are the same still address pose (84 was
  // "where the trace starts to rise", not a different pose), so 72 sits in the
  // middle of it; 446 is mid follow-through - hands at head height, torso still
  // turning - while 495-516 is the upright, hands-overhead finish. The trace's
  // first plateau at 446 is a pause as the arms fold, not the finish.
  const cases = [
    { name: 'rory (real time)', fixture: rory,   address: 24,  top: 70,  impact: 102, finish: 143 },
    { name: 'slow motion',      fixture: slowmo, address: 72,  top: 263, impact: 391, finish: 498 },
  ];

  for (const c of cases) {
    it(`resolves address -> top -> impact -> finish on ${c.name}`, () => {
      const a = analyzeReferenceClip(frames(c.fixture), golf.laterality as LateralityConfig, golf);
      expect(Math.abs(a.phases.address - c.address)).toBeLessThanOrEqual(12);
      expect(Math.abs(a.phases.top - c.top)).toBeLessThanOrEqual(12);
      expect(Math.abs(a.phases.impact - c.impact)).toBeLessThanOrEqual(12);
      expect(Math.abs(a.phases.finish - c.finish)).toBeLessThanOrEqual(12);
      expect(a.phases.address).toBeLessThan(a.phases.top);
      expect(a.phases.top).toBeLessThan(a.phases.impact);
      expect(a.phases.impact).toBeLessThan(a.phases.finish);
    });

    it(`produces physically sane metrics on ${c.name}`, () => {
      const a = analyzeReferenceClip(frames(c.fixture), golf.laterality as LateralityConfig, golf);
      // Ranges measured across four tour players; these bounds are
      // deliberately wider than that spread, so they catch a broken
      // measurement rather than policing swing style.
      expect(a.metrics.spineTilt.value).toBeGreaterThan(10);
      expect(a.metrics.spineTilt.value).toBeLessThan(40);
      expect(a.metrics.handHeightAtTop.value).toBeGreaterThan(0.8);
      expect(a.metrics.handHeightAtTop.value).toBeLessThan(3.0);
      expect(Math.abs(a.metrics.earlyExtension.value)).toBeLessThan(0.5);
      expect(Math.abs(a.metrics.headSway.value)).toBeLessThan(0.5);
    });
  }

  it('resolves a right-handed tour swing whose hands pass right over the body axis as right-handed', () => {
    // Production reference extraction iron-swing-20260827-ee07cc (Rory
    // McIlroy, down the line - at the finish his back is to the camera and
    // his right foot is up on its toe). Mid-downswing the hands pass within
    // 1-2 cm of the vertical axis through the hips; the first version of
    // swingRotation summed per-frame angle changes, six of those near-axis
    // frames jumped by 1.4-3.1 rad, and it resolved LEFT with confidence.
    const a = analyzeReferenceClip(ee07cc as unknown as FrameLandmarks[], golf.laterality as LateralityConfig, golf);
    expect(a.side).toBe('right');
    expect(a.lateralityConfident).toBe(true);
  });

  it('resolves both tour swings as right-handed from the swing\'s own rotation', () => {
    for (const fixture of [rory, slowmo]) {
      const a = analyzeReferenceClip(frames(fixture), golf.laterality as LateralityConfig, golf);
      expect(a.side).toBe('right');
      expect(a.lateralityConfident).toBe(true);
      expect(a.lateralityMargin.basis).toBe('swing_rotation');
    }
  });

  // #40: computeCameraOrientation averages the shoulder vector over EVERY
  // frame in the clip, which is valid for basketball (a free throw has
  // little yaw rotation) but not for golf - a swing rotates ~350 degrees, so
  // the whole-clip average (a.canonicalYawDegrees) is meaningless for golf.
  // Classification therefore has to run on the ADDRESS frame alone, where
  // the golfer is still and actually side-on to the camera as instructed
  // (content/skills/golf-iron-swing.json's instructions[]) - not on
  // a.canonicalYawDegrees, which is the artifact this section pins.
  for (const c of cases) {
    it(`classifies ${c.name} as sagittal at the address frame, matching its declared referenceView`, () => {
      const a = analyzeReferenceClip(frames(c.fixture), golf.laterality as LateralityConfig, golf);
      const addressFrame = frames(c.fixture).slice(a.phases.address, a.phases.address + 1);
      const addressYaw = orientationToYawDegrees(computeCameraOrientation(addressFrame));
      expect(classifyCameraView(addressYaw)).toBe(golf.referenceView);
    });
  }

  it('pins the #40 artifact: the whole-clip average misclassifies rory as coronal', () => {
    // Verified directly against the committed fixture, 2026-08-25:
    //   whole-clip yaw  -33.81deg -> coronal (WRONG - this is a sagittal clip)
    //   address-frame yaw -98.13deg -> sagittal (matches golf's declared referenceView)
    // This assertion exists so the #40 divergence is pinned as a fact about
    // this fixture, not folklore repeated in a comment - if
    // computeCameraOrientation or the fixture ever changes such that this
    // goes green as 'sagittal', that is a real change worth noticing, not
    // noise to silence.
    const a = analyzeReferenceClip(frames(rory), golf.laterality as LateralityConfig, golf);
    expect(a.canonicalYawDegrees).toBeCloseTo(-33.81, 1);
    expect(classifyCameraView(a.canonicalYawDegrees)).toBe('coronal');
  });
});
