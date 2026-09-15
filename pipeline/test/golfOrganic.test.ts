import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { analyzeReferenceClip } from '../src/analyzeReferenceClip';
import { analyzeAttempt } from '../src/analyzeAttempt';
import { buildToleranceProfile } from '../src/diff';
import { mirrorFrames } from '../src/mirror';
import type { FrameLandmarks, LateralityConfig } from '../src/types';
import type { SkillDefinition } from '../src/skill';
import rory from './fixtures/real-clip-golf-dtl-rory.json';
import slowmo from './fixtures/real-clip-golf-dtl-slowmo.json';
import c9724 from './fixtures/real-clip-golf-organic-9724.json';
import c9725 from './fixtures/real-clip-golf-organic-9725.json';
import c9726 from './fixtures/real-clip-golf-organic-9726.json';
import c9729 from './fixtures/real-clip-golf-organic-9729.json';
import c9732 from './fixtures/real-clip-golf-organic-9732.json';
import c9733 from './fixtures/real-clip-golf-organic-9733.json';
import c9735 from './fixtures/real-clip-golf-organic-9735.json';

// Real iPhone recordings of two golfers at a driving range
// (scripts/harvest-inbox/golf/IMG_97xx.MOV), one right-handed and one
// left-handed. Every expected frame below was checked by rendering the
// skeleton onto that exact video frame and looking at it, 2026-09-14 - not
// read off a signal trace. Handedness was read from the video first (ball
// side, direction of the finish) and only then compared with the pipeline.
// Tolerance is 4 frames (~0.13s): these are phone-speed swings, where a
// downswing is 7-16 frames and 4 frames off is still the same event.

const golf = JSON.parse(readFileSync(new URL('../../content/skills/golf-iron-swing.json', import.meta.url), 'utf8')) as SkillDefinition;
const lateralityConfig = golf.laterality as LateralityConfig;
const organic = (f: unknown) => (f as { frames: FrameLandmarks[] }).frames;
const results = (f: unknown) => (f as { results: FrameLandmarks[] }).results;

interface Case {
  name: string;
  frames: FrameLandmarks[];
  side: 'right' | 'left';
  phases: { address: number; top: number; impact: number; finish: number };
  // Filmed from directly behind: forward bend is invisible, so posture
  // metrics must be omitted, not scored.
  rearView?: boolean;
  note: string;
}

const CASES: Case[] = [
  { name: 'IMG_9725', frames: organic(c9725), side: 'right', phases: { address: 39, top: 56, impact: 63, finish: 69 },
    note: 'hands wobble mid-backswing (a 0.034 dip) - the old nearest-local-extremum walk stopped on it' },
  { name: 'IMG_9726', frames: organic(c9726), side: 'left', phases: { address: 86, top: 100, impact: 111, finish: 123 },
    note: 'hands peak mid follow-through at 118 then settle lower into the held finish at 123' },
  { name: 'IMG_9729', frames: organic(c9729), side: 'right', phases: { address: 6, top: 31, impact: 47, finish: 58 }, rearView: true,
    note: 'waggle, then a takeaway that drops the hands before they rise - a height-only address landed mid-takeaway' },
  { name: 'IMG_9732', frames: organic(c9732), side: 'left', phases: { address: 164, top: 182, impact: 194, finish: 204 },
    note: '8s clip: repeated setups and a peace sign to the camera before the real swing in the last second' },
  { name: 'IMG_9733', frames: organic(c9733), side: 'left', phases: { address: 12, top: 29, impact: 39, finish: 47 },
    note: 'short clip, swing starts within half a second of recording' },
  { name: 'IMG_9735', frames: organic(c9735), side: 'right', phases: { address: 44, top: 74, impact: 88, finish: 101 }, rearView: true,
    note: 'filmed from behind, with waggles through the setup' },
];

describe('golf-iron-swing on real organic phone recordings (both handednesses)', () => {
  for (const c of CASES) {
    describe(`${c.name} (${c.side}-handed) - ${c.note}`, () => {
      const a = analyzeReferenceClip(c.frames, lateralityConfig, golf);

      it('resolves each key event on the frame that shows it in the video', () => {
        for (const phase of ['address', 'top', 'impact', 'finish'] as const) {
          expect(Math.abs(a.phases[phase]! - c.phases[phase]), `${phase}: got ${a.phases[phase]}, expected ${c.phases[phase]}`).toBeLessThanOrEqual(4);
        }
      });

      it('resolves handedness confidently and correctly', () => {
        expect(a.side).toBe(c.side);
        expect(a.lateralityConfident).toBe(true);
        expect(a.lateralityMargin.basis).toBe('swing_rotation');
      });

      it('a mirrored copy of the same swing reads as the other hand, with the same key events', () => {
        const m = analyzeReferenceClip(mirrorFrames(c.frames), lateralityConfig, golf);
        expect(m.side).toBe(c.side === 'right' ? 'left' : 'right');
        expect(m.phases).toEqual(a.phases);
      });

      if (c.rearView) {
        it('omits the posture metrics a camera behind the golfer cannot see, keeps hand height at the top', () => {
          expect(Object.keys(a.metrics).sort()).toEqual(['handHeightAtTop']);
        });
      } else {
        it('scores every metric from this side-on view', () => {
          expect(Object.keys(a.metrics).sort()).toEqual(['earlyExtension', 'handHeightAtTop', 'headSway', 'spineTilt', 'spineTiltAtImpact']);
        });
      }
    });
  }

  it('mirrors direction-sensitive metrics for a left-handed swing, so a mirrored clip measures the same', () => {
    const a = analyzeReferenceClip(organic(c9726), lateralityConfig, golf);
    const m = analyzeReferenceClip(mirrorFrames(organic(c9726)), lateralityConfig, golf);
    for (const name of Object.keys(a.metrics)) {
      expect(m.metrics[name]!.value, name).toBeCloseTo(a.metrics[name]!.value, 6);
    }
  });

  describe('as a live attempt', () => {
    const tolerances = Object.fromEntries(golf.metrics.map((m) => [m.name, m.tolerance]));
    const profile = buildToleranceProfile(
      [results(rory), results(slowmo)].map((f) => analyzeReferenceClip(f, lateralityConfig, golf).metrics),
      tolerances as never,
    );

    it('accepts a complete swing of either hand', () => {
      for (const frames of [organic(c9725), organic(c9726), organic(c9729)]) {
        expect(analyzeAttempt(frames, profile, lateralityConfig, golf).valid).toBe(true);
      }
    });

    it('rejects a recording that starts at the top of the backswing instead of inventing an address', () => {
      // IMG_9724 opens with the club already overhead: there is no setup in
      // the clip, and detection honestly puts address and top on frame 0.
      const r = analyzeAttempt(organic(c9724), profile, lateralityConfig, golf);
      expect(r.valid).toBe(false);
      if (!r.valid) {
        expect(r.validity.failure).toBe('incomplete_motion');
        expect(r.validity.message).toMatch(/start recording/i);
      }
    });

    it('diffs only the metrics the camera angle can measure', () => {
      const r = analyzeAttempt(organic(c9735), profile, lateralityConfig, golf);
      expect(r.valid).toBe(true);
      if (r.valid) expect(Object.keys(r.diffs)).toEqual(['handHeightAtTop']);
    });
  });
});
