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
import nadalFront from './fixtures/real-clip-tennis-forehand-nadal-front-2010.json';
import refAlcaraz from './fixtures/real-clip-tennis-forehand-ref-a8749840ad.json';
import refMusetti from './fixtures/real-clip-tennis-forehand-ref-7894e06f13.json';
import ref0a52 from './fixtures/real-clip-tennis-forehand-ref-0a52c4f9e0.json';
import ref930a from './fixtures/real-clip-tennis-forehand-ref-930a917375.json';
import phone1015 from './fixtures/real-clip-tennis-forehand-phone-1015.json';
import phone1039 from './fixtures/real-clip-tennis-forehand-phone-1039.json';
import { shoulderOrderImage } from '../src/validity';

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
    // Ball meets the strings at frame 183-184. This player swings on a flat
    // path: the wrist sits between 0.36 and 0.47 torso lengths above the hips
    // for the twelve frames BEFORE the ball (173-184), so a fixed contact
    // height of 0.4 fires mid-plateau, six frames early. The tolerance was 6
    // and hid it; see stroke.ts on scaling the cue to the swing's own rise.
    expect(Math.abs(a.phases.contact - 184)).toBeLessThanOrEqual(3);
    expect(Math.abs(a.phases.finish - 238)).toBeLessThanOrEqual(6);
    expect(attempt(framesOf(nadal)).valid).toBe(true);
  });

  // Read off the video with the skeleton drawn on (2026-09-15), 18s, 30fps,
  // filmed from in front - the framing this skill asks a user for. The player
  // is left-handed and takes the racket back in a high loop, which is what
  // breaks a ready search along the shoulder line: mid-takeback the wrist
  // passes FURTHER FORWARD along that line (-0.04 shoulder widths at frame
  // 330) than it ever sits in the ready stance itself (-0.19), so the search
  // stopped at 336, racket already up and back. Measured on this clip before
  // the fix.
  it('nadal 2010 (front view, high loop takeback): ready is the stance, not a frame inside the takeback', () => {
    const a = analyzeReferenceClip(framesOf(nadalFront), lateralityConfig, forehand);
    expect(a.side).toBe('left');
    // Racket in front, feet set, frames ~120-185; the unit turn starts ~190.
    expect(a.phases.ready).toBeGreaterThanOrEqual(110);
    expect(a.phases.ready).toBeLessThanOrEqual(200);
    // Racket furthest back, low, just before the forward swing.
    expect(Math.abs(a.phases.backswingTop - 362)).toBeLessThanOrEqual(15);
    // Ball on the strings at 388-390.
    expect(Math.abs(a.phases.contact - 388)).toBeLessThanOrEqual(6);
    // The racket keeps travelling to a wrap over the far shoulder at ~420,
    // but `finish` is the top of the WRIST's rise, and the wrist peaks at
    // 407-412 (1.35 torso lengths above the hips) before it starts back down.
    expect(Math.abs(a.phases.finish - 410)).toBeLessThanOrEqual(10);
    expect(attempt(framesOf(nadalFront)).valid).toBe(true);
  });

  it('dimitrov slow motion (~4x, complete stroke): contact within 3 frames of the ball', () => {
    const a = analyzeReferenceClip(framesOf(dimitrovSlowmo), lateralityConfig, forehand);
    expect(a.side).toBe('right');
    // Ready stance, racket in front; the turn starts at ~110-115 (checked
    // frame by frame on the video, 2026-09-15), and `ready` is the END of
    // that stance, so anything up to the turn is right. The bound was 100
    // when ready was searched along the shoulder line.
    expect(a.phases.ready).toBeLessThanOrEqual(120);
    expect(Math.abs(a.phases.backswingTop - 245)).toBeLessThanOrEqual(15);
    expect(Math.abs(a.phases.contact - 333)).toBeLessThanOrEqual(3);
    expect(Math.abs(a.phases.finish - 366)).toBeLessThanOrEqual(6);
    expect(attempt(framesOf(dimitrovSlowmo)).valid).toBe(true);
  });

  // The four front-view clips the forehand band is built from, each with its
  // ball frame read off scripts/downloads/<clip>.mp4 (2026-09-16). These are
  // the clips a user's stroke is actually compared against, and
  // `elbowAngleAtContact` is measured at whatever frame `contact` picks, so
  // a contact that misses the ball measures the wrong posture into the band
  // itself. 930a917375 was the second clip the fixed 0.4 height cue missed:
  // the wrist bumps to 0.61 at frame 204 and settles back to 0.46 by the
  // ball at 208, so the crossing fired four frames early.
  it.each([
    ['a8749840ad (Alcaraz, the display reference)', refAlcaraz, 47],
    ['7894e06f13 (Musetti)', refMusetti, 26],
    ['0a52c4f9e0', ref0a52, 187],
    ['930a917375', ref930a, 208],
  ] as const)('reference clip %s: contact within 3 frames of the ball', (_label, clip, ball) => {
    const a = analyzeReferenceClip(framesOf(clip), lateralityConfig, forehand);
    expect(Math.abs(a.phases.contact - ball)).toBeLessThanOrEqual(3);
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

  // Real phone recordings (test_vids/forehand, iPhone 4K portrait at 30fps,
  // the player filling about a fifth of the frame), extracted with the
  // production iOS extractor. Both were refused before 2026-09-18. Frames
  // were read off the video.
  it('phone IMG_1015: a stroke carried across the body by the trunk turn is found', () => {
    // Racket held in front at frame 0, furthest back at ~27-30, ball on the
    // strings at ~45-46, wrist highest at ~49-50. The wrist sweeps 3.2 torso
    // lengths across the image, but most of that is the trunk turning, so
    // along each frame's own (turning) shoulder line it read 0.49 shoulder
    // widths, under the floor, and the clip's only stroke was refused as
    // "incomplete motion". stroke.ts now measures against the shoulder line
    // at the bottom of the swing (MIN_ACROSS_BODY).
    const a = analyzeReferenceClip(framesOf(phone1015), lateralityConfig, forehand);
    expect(a.side).toBe('right');
    // Both hands on the racket in front through frame 6; at 7 the free hand
    // leaves the throat and the unit turn starts. `ready` is the END of the
    // stance, so 5-8 is right.
    expect(a.phases.ready).toBeGreaterThanOrEqual(5);
    expect(a.phases.ready).toBeLessThanOrEqual(8);
    expect(Math.abs(a.phases.backswingTop - 28)).toBeLessThanOrEqual(6);
    expect(Math.abs(a.phases.contact - 45)).toBeLessThanOrEqual(3);
    expect(Math.abs(a.phases.finish - 50)).toBeLessThanOrEqual(3);
    expect(attempt(framesOf(phone1015)).valid).toBe(true);
  });

  it('phone IMG_1039: filmed from in front, then the player turns and walks away - not "filmed from behind"', () => {
    // The stroke is in the first ~30 frames, facing the camera. Then he
    // turns his back and walks off for the rest of the clip, which is most
    // of its frames. Judged over the whole clip, the shoulders read "from
    // behind". Only the stroke matters. The clip opens mid-takeback,
    // so there is no ready stance to find, and that is the honest refusal.
    expect(shoulderOrderImage(framesOf(phone1039))).toBeGreaterThan(0);
    const result = attempt(framesOf(phone1039));
    expect(result.valid).toBe(false);
    if (!result.valid) expect(result.validity.failure).toBe('incomplete_motion');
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
    // A complete stroke keeps everything - one metric per phase in phaseOrder
    // since 2026-09-17, when backswingTop and finish stopped rendering as
    // "Not measured for this skill yet".
    expect(Object.keys(analyzeReferenceClip(framesOf(nadal), lateralityConfig, forehand).metrics).sort())
      .toEqual(['elbowAngleAtContact', 'elbowAngleAtTop', 'followThroughHeight', 'stanceWidthAtReady']);
  });

  it('resolves a confident racket arm on every clip, never guessing', () => {
    for (const frames of [results(dimitrovRep1), results(dimitrovRep2), framesOf(nadal), framesOf(dimitrovSlowmo)]) {
      const a = analyzeReferenceClip(frames, lateralityConfig, forehand);
      expect(a.lateralityConfident).toBe(true);
    }
  });
});
