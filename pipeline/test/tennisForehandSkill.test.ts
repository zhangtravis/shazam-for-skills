import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { analyzeReferenceClip } from '../src/analyzeReferenceClip';
import { analyzeAttempt } from '../src/analyzeAttempt';
import { buildToleranceProfile } from '../src/diff';
import { mirrorFrames } from '../src/mirror';
import type { FrameLandmarks, LateralityConfig } from '../src/types';
import type { SkillDefinition } from '../src/skill';
import dimitrovRep1 from './fixtures/real-clip-tennis-forehand-dimitrov-rep1.json';
import dimitrovRep2 from './fixtures/real-clip-tennis-forehand-dimitrov-rep2.json';
import nadal from './fixtures/real-clip-tennis-forehand-nadal.json';
import dimitrovSlowmo from './fixtures/real-clip-tennis-forehand-dimitrov-slowmo.json';
import backview from './fixtures/real-clip-tennis-forehand-backview.json';

const forehand = JSON.parse(readFileSync(new URL('../../content/skills/tennis-forehand.json', import.meta.url), 'utf8')) as SkillDefinition;
const lateralityConfig = forehand.laterality as LateralityConfig;
const results = (f: unknown) => (f as { results: FrameLandmarks[] }).results;
const framesOf = (f: unknown) => (f as { frames: FrameLandmarks[] }).frames;

function attempt(frames: FrameLandmarks[]) {
  const reference = analyzeReferenceClip(frames, lateralityConfig, forehand);
  const tolerances = Object.fromEntries(forehand.metrics.map((m) => [m.name, m.tolerance]));
  return analyzeAttempt(frames, buildToleranceProfile([reference.metrics], tolerances as never), lateralityConfig, forehand);
}

// Every expected frame below was read off the source video with the
// skeleton drawn on it (2026-09-14), not off a signal trace: contact is the
// frame with the ball on the strings, backswing top the racket furthest back,
// finish the wrap over the far shoulder, ready the still stance before the
// takeback. See stroke.ts for how each is found.
describe('tennis-forehand key events on real clips', () => {
  it('nadal (left-handed, 30fps, complete stroke): all four events, attempt accepted', () => {
    const a = analyzeReferenceClip(framesOf(nadal), lateralityConfig, forehand);
    expect(a.side).toBe('left');
    // Racket held up in front, feet square, frames 0-50; the turn starts ~60.
    expect(a.phases.ready).toBeLessThanOrEqual(50);
    // Racket furthest back and dropping into the loop, ~110-150.
    expect(a.phases.backswingTop).toBeGreaterThanOrEqual(105);
    expect(a.phases.backswingTop).toBeLessThanOrEqual(150);
    // Ball meets the strings at frame 183-184.
    expect(Math.abs(a.phases.contact - 184)).toBeLessThanOrEqual(6);
    expect(Math.abs(a.phases.finish - 238)).toBeLessThanOrEqual(6);
    expect(attempt(framesOf(nadal)).valid).toBe(true);
  });

  it('dimitrov slow motion (~4x, complete stroke): contact within 3 frames of the ball', () => {
    const a = analyzeReferenceClip(framesOf(dimitrovSlowmo), lateralityConfig, forehand);
    expect(a.side).toBe('right');
    // Ready stance, racket in front, frames 0-100; takeback reaches the top ~245.
    expect(a.phases.ready).toBeLessThanOrEqual(100);
    expect(Math.abs(a.phases.backswingTop - 245)).toBeLessThanOrEqual(15);
    expect(Math.abs(a.phases.contact - 333)).toBeLessThanOrEqual(3);
    expect(Math.abs(a.phases.finish - 366)).toBeLessThanOrEqual(6);
    expect(attempt(framesOf(dimitrovSlowmo)).valid).toBe(true);
  });

  it('dimitrov mid-rally clip that opens at the top of the backswing: contact and finish found, attempt rejected as incomplete', () => {
    // The ball is on the strings at frame 63-64. The earlier armExtension
    // chain put contact at 75, where the racket is already past the ball.
    const a = analyzeReferenceClip(results(dimitrovRep2), lateralityConfig, forehand);
    expect(Math.abs(a.phases.contact - 63)).toBeLessThanOrEqual(3);
    expect(Math.abs(a.phases.finish - 96)).toBeLessThanOrEqual(6);
    const result = attempt(results(dimitrovRep2));
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.validity.failure).toBe('incomplete_motion');
  });

  it('dimitrov-rep1 holds only a takeback - no forward swing - so it is rejected, not scored', () => {
    // Frames 0-224: ready, unit turn, racket back; the clip ends before the
    // forward swing. The old chain reported "contact" at 186 anyway.
    const a = analyzeReferenceClip(results(dimitrovRep1), lateralityConfig, forehand);
    expect(a.phases.contact).toBe(a.phases.ready);
    const result = attempt(results(dimitrovRep1));
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.validity.failure).toBe('incomplete_motion');
  });

  it('a clip filmed from behind the player is rejected (backview, which also opens on an edit)', () => {
    // From behind, the racket arm is hidden at contact: the ball reaches the
    // strings at ~180 and the height cue fires at ~143. Ask for a re-record.
    const result = attempt(framesOf(backview));
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.validity.failure).toBe('filmed_from_behind');
  });

  it('a mirrored copy of nadal reads right-handed with the same key events', () => {
    const original = analyzeReferenceClip(framesOf(nadal), lateralityConfig, forehand);
    const mirrored = analyzeReferenceClip(mirrorFrames(framesOf(nadal)), lateralityConfig, forehand);
    expect(mirrored.side).toBe('right');
    expect(Math.abs(mirrored.phases.contact - original.phases.contact)).toBeLessThanOrEqual(2);
    expect(Math.abs(mirrored.phases.finish - original.phases.finish)).toBeLessThanOrEqual(2);
  });

  it('produces physically sane metrics on the complete strokes', () => {
    for (const clip of [nadal, dimitrovSlowmo]) {
      const a = analyzeReferenceClip(framesOf(clip), lateralityConfig, forehand);
      expect(a.metrics.elbowAngleAtContact!.value).toBeGreaterThan(100);
      expect(a.metrics.elbowAngleAtContact!.value).toBeLessThanOrEqual(180);
      expect(a.metrics.stanceWidthAtReady!.value).toBeGreaterThan(0.5);
      expect(a.metrics.stanceWidthAtReady!.value).toBeLessThan(4);
    }
  });

  it('as a reference, a clip keeps only the metrics read at moments it contains', () => {
    // dimitrov-rep2 opens at the top of the backswing: no ready stance to
    // measure, but a real contact.
    const rep2 = analyzeReferenceClip(results(dimitrovRep2), lateralityConfig, forehand);
    expect(rep2.metrics.stanceWidthAtReady).toBeUndefined();
    expect(rep2.metrics.elbowAngleAtContact).toBeDefined();
    // dimitrov-rep1 has no stroke at all; backview is filmed from behind.
    expect(Object.keys(analyzeReferenceClip(results(dimitrovRep1), lateralityConfig, forehand).metrics)).toEqual([]);
    expect(Object.keys(analyzeReferenceClip(framesOf(backview), lateralityConfig, forehand).metrics)).toEqual([]);
    // A complete stroke keeps everything.
    expect(Object.keys(analyzeReferenceClip(framesOf(nadal), lateralityConfig, forehand).metrics).sort())
      .toEqual(['elbowAngleAtContact', 'stanceWidthAtReady']);
  });

  it('resolves a confident racket arm on every clip, never guessing', () => {
    for (const frames of [results(dimitrovRep1), results(dimitrovRep2), framesOf(nadal), framesOf(dimitrovSlowmo)]) {
      const a = analyzeReferenceClip(frames, lateralityConfig, forehand);
      expect(a.lateralityConfident).toBe(true);
    }
  });
});
