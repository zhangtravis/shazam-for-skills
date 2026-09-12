import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { analyzeReferenceClip } from '../src/analyzeReferenceClip';
import type { FrameLandmarks, LateralityConfig } from '../src/types';
import dimitrovRep1 from './fixtures/real-clip-tennis-forehand-dimitrov-rep1.json';
import dimitrovRep2 from './fixtures/real-clip-tennis-forehand-dimitrov-rep2.json';

const forehand = JSON.parse(readFileSync(new URL('../../content/skills/tennis-forehand.json', import.meta.url), 'utf8'));
const frames = (f: any) => f.results as unknown as FrameLandmarks[];

describe('tennis-forehand on real clips', () => {
  // Ground truth read off the smoothed wristHeight/armExtension traces by hand
  // and confirmed against real overlaid frames (contact on dimitrov-rep2
  // lands on a frame with the ball visibly on the strings), 2026-09-11.
  // Tolerances are +/-10 frames: phase detection is allowed to disagree with
  // a human eye by a fraction of a second, but not land on a different event.
  const cases = [
    // Ordinary case: a clean, complete rep with a real still ready position
    // before the backswing - all four phases resolve distinctly.
    { name: 'dimitrov, full rep', fixture: dimitrovRep1, ready: 20, backswingTop: 114, contact: 186, finish: 192 },
    // Adversarial case: this clip is the SECOND forehand of a continuous
    // rally exchange (docs §6.4's "real form variance" case) - it opens with
    // the player still finishing recovery from the PRIOR shot, so there is
    // no still ready moment for `initial_plateau` to find before the next
    // backswing begins. `ready` and `backswingTop` collapse onto the same
    // frame on every smoothing window tested (9-41) - this is the clip
    // genuinely lacking the event, not a stalled walk (confirmed by
    // overlaying the clip's own opening frames: the racket is already at the
    // top of a backswing at frame 0). `contact` is unaffected - it is found
    // by a global search independent of `ready`/`backswingTop` - and lands
    // on the one frame in this fixture where the ball is visibly on the
    // strings.
    { name: 'dimitrov, mid-rally (no ready pause)', fixture: dimitrovRep2, ready: 10, backswingTop: 10, contact: 75, finish: 81 },
  ];

  for (const c of cases) {
    it(`resolves ready -> backswingTop -> contact -> finish on ${c.name}`, () => {
      const a = analyzeReferenceClip(frames(c.fixture), forehand.laterality as LateralityConfig, forehand);
      expect(Math.abs(a.phases.ready - c.ready)).toBeLessThanOrEqual(10);
      expect(Math.abs(a.phases.backswingTop - c.backswingTop)).toBeLessThanOrEqual(10);
      expect(Math.abs(a.phases.contact - c.contact)).toBeLessThanOrEqual(10);
      expect(Math.abs(a.phases.finish - c.finish)).toBeLessThanOrEqual(10);
      // Adjacent phases may coincide (docs/PIPELINE.md §6.5) but never invert.
      expect(a.phases.ready).toBeLessThanOrEqual(a.phases.backswingTop);
      expect(a.phases.backswingTop).toBeLessThanOrEqual(a.phases.contact);
      expect(a.phases.contact).toBeLessThan(a.phases.finish);
    });

    it(`produces physically sane metrics on ${c.name}`, () => {
      const a = analyzeReferenceClip(frames(c.fixture), forehand.laterality as LateralityConfig, forehand);
      // Ranges measured across five real forehand clips (four different
      // players, two camera angles); these bounds are deliberately much
      // wider than that spread, so they catch a broken measurement rather
      // than policing swing style.
      expect(a.metrics.elbowAngleAtContact.value).toBeGreaterThan(100);
      expect(a.metrics.elbowAngleAtContact.value).toBeLessThanOrEqual(180);
      expect(a.metrics.stanceWidthAtReady.value).toBeGreaterThan(0.5);
      expect(a.metrics.stanceWidthAtReady.value).toBeLessThan(4);
    });

    it(`resolves a confident dominant limb on ${c.name}, never guessing`, () => {
      const a = analyzeReferenceClip(frames(c.fixture), forehand.laterality as LateralityConfig, forehand);
      expect(a.lateralityConfident).toBe(true);
      expect(a.lateralityMargin.basis).toBe('both_limbs');
    });
  }

  it('contact lands on the frame with the ball visibly on the strings (dimitrov-rep2)', () => {
    // The strongest ground-truth check available: overlaying frame 75 of
    // this fixture onto the source video shows the tennis ball touching the
    // racket strings. `armExtension`'s global max is not a proxy for
    // contact here - it IS contact, confirmed by the one signal neither
    // wristYImage nor elbowAngle can fake: the ball itself.
    const a = analyzeReferenceClip(frames(dimitrovRep2), forehand.laterality as LateralityConfig, forehand);
    expect(a.phases.contact).toBe(75);
  });
});
