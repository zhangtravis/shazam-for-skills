import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { analyzeReferenceClip } from '../src/analyzeReferenceClip';
import type { FrameLandmarks, LateralityConfig } from '../src/types';
import rory from './fixtures/real-clip-golf-dtl-rory.json';
import slowmo from './fixtures/real-clip-golf-dtl-slowmo.json';

const golf = JSON.parse(readFileSync(new URL('../../content/skills/golf-iron-swing.json', import.meta.url), 'utf8'));
const frames = (f: any) => f.results as unknown as FrameLandmarks[];

describe('golf-iron-swing on real down-the-line clips', () => {
  // Ground truth read off the smoothed hand-height trace by hand, 2026-08-25.
  // Tolerances are +/-12 frames: phase detection is allowed to disagree with a
  // human eye by ~0.4s on a 4s swing, but not to land on a different event.
  const cases = [
    { name: 'rory (real time)', fixture: rory,   address: 24,  top: 70,  impact: 102, finish: 143 },
    { name: 'slow motion',      fixture: slowmo, address: 84,  top: 263, impact: 391, finish: 446 },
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

  it('resolves laterality as not applicable, never guessing a dominant limb', () => {
    const a = analyzeReferenceClip(frames(rory), golf.laterality as LateralityConfig, golf);
    expect(a.lateralityConfident).toBe(true);
    expect(a.lateralityMargin.basis).toBe('not_applicable');
  });

  it('is classified sagittal, matching its declared referenceView', () => {
    // A golfer stands side-on to the target, so from down-the-line the
    // shoulder line runs away from the camera in depth. This is the
    // classification golf and basketball use opposite words for.
    expect(golf.referenceView).toBe('sagittal');
  });
});
