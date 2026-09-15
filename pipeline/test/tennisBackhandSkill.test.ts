import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { analyzeReferenceClip } from '../src/analyzeReferenceClip';
import { analyzeAttempt } from '../src/analyzeAttempt';
import { buildToleranceProfile } from '../src/diff';
import { mirrorFrames } from '../src/mirror';
import type { FrameLandmarks, LateralityConfig } from '../src/types';
import type { SkillDefinition } from '../src/skill';
import federerA from './fixtures/real-clip-tennis-backhand-federer-a.json';
import federerB from './fixtures/real-clip-tennis-backhand-federer-b.json';
import wawrinka from './fixtures/real-clip-tennis-backhand-wawrinka.json';
import wawrinkaRally from './fixtures/real-clip-tennis-backhand-wawrinka-rally.json';

const backhand = JSON.parse(readFileSync(new URL('../../content/skills/tennis-backhand-one-handed.json', import.meta.url), 'utf8')) as SkillDefinition;
const lateralityConfig = backhand.laterality as LateralityConfig;
const results = (f: unknown) => (f as { results: FrameLandmarks[] }).results;
const framesOf = (f: unknown) => (f as { frames: FrameLandmarks[] }).frames;

function attempt(frames: FrameLandmarks[]) {
  const reference = analyzeReferenceClip(frames, lateralityConfig, backhand);
  const tolerances = Object.fromEntries(backhand.metrics.map((m) => [m.name, m.tolerance]));
  return analyzeAttempt(frames, buildToleranceProfile([reference.metrics], tolerances as never), lateralityConfig, backhand);
}

// Expected frames were read off the source video with the skeleton drawn on
// it (2026-09-14): contact is the frame with the ball on the strings. The
// earlier wristSpeed chain put contact at 48 / 140 / 115 on the first three
// clips - 20-25 frames into the follow-through - and finish a fixed 0.2s
// after that.
describe('tennis-backhand-one-handed key events on real clips', () => {
  it('federer-b (complete stroke, low ball taken crouched): all four events, attempt accepted', () => {
    const a = analyzeReferenceClip(results(federerB), lateralityConfig, backhand);
    expect(a.side).toBe('right');
    // Still, racket in front, before the turn starting ~25.
    expect(a.phases.ready).toBeLessThanOrEqual(25);
    // Racket back behind the left shoulder.
    expect(Math.abs(a.phases.backswingTop - 86)).toBeLessThanOrEqual(10);
    // Ball on the strings at 114-116. A height cue lands at 124 here - the
    // wrist is only 0.10 torso lengths above the hips at contact.
    expect(Math.abs(a.phases.contact - 115)).toBeLessThanOrEqual(3);
    expect(Math.abs(a.phases.finish - 145)).toBeLessThanOrEqual(6);
    expect(attempt(results(federerB)).valid).toBe(true);
  });

  it('wawrinka rally clip (25fps, an edit at frame 33): the stroke after the edit, attempt accepted', () => {
    const a = analyzeReferenceClip(framesOf(wawrinkaRally), lateralityConfig, backhand);
    expect(a.phases.ready).toBeGreaterThanOrEqual(33);
    expect(a.phases.ready).toBeLessThan(a.phases.backswingTop);
    expect(Math.abs(a.phases.backswingTop - 256)).toBeLessThanOrEqual(10);
    expect(Math.abs(a.phases.contact - 296)).toBeLessThanOrEqual(3);
    expect(Math.abs(a.phases.finish - 342)).toBeLessThanOrEqual(6);
    expect(attempt(framesOf(wawrinkaRally)).valid).toBe(true);
  });

  it('clips that open at the top of the backswing: contact and finish found, attempt rejected as incomplete', () => {
    for (const [clip, contact, finish] of [[results(federerA), 27, 61], [results(wawrinka), 57, 106]] as const) {
      const a = analyzeReferenceClip(clip, lateralityConfig, backhand);
      expect(Math.abs(a.phases.contact - contact)).toBeLessThanOrEqual(3);
      expect(Math.abs(a.phases.finish - finish)).toBeLessThanOrEqual(6);
      const result = attempt(clip);
      expect(result.valid).toBe(false);
      if (!result.valid) expect(result.validity.failure).toBe('incomplete_motion');
    }
  });

  it('a mirrored copy of federer-b reads left-handed with the same key events', () => {
    const original = analyzeReferenceClip(results(federerB), lateralityConfig, backhand);
    const mirrored = analyzeReferenceClip(mirrorFrames(results(federerB)), lateralityConfig, backhand);
    expect(original.lateralityConfident).toBe(true);
    expect(mirrored.side).toBe('left');
    expect(Math.abs(mirrored.phases.contact - original.phases.contact)).toBeLessThanOrEqual(2);
    expect(Math.abs(mirrored.phases.finish - original.phases.finish)).toBeLessThanOrEqual(2);
  });

  it('produces a physically plausible elbow angle at contact', () => {
    for (const clip of [results(federerA), results(federerB), results(wawrinka), framesOf(wawrinkaRally)]) {
      const a = analyzeReferenceClip(clip, lateralityConfig, backhand);
      expect(a.metrics.elbowAngleAtContact!.value).toBeGreaterThan(60);
      expect(a.metrics.elbowAngleAtContact!.value).toBeLessThanOrEqual(180);
      expect(a.lateralityConfident).toBe(true);
    }
  });
});
