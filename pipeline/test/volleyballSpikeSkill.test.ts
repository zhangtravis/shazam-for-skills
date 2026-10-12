import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { analyzeReferenceClip } from '../src/analyzeReferenceClip';
import type { FrameLandmarks, LateralityConfig, SkillDefinition } from '../src/types';

/**
 * The volleyball spike, driven by the skill file on disk rather than by a copy
 * inlined here - a hand-written copy drifts from `content/skills/` with nothing
 * noticing (golfSkill.test.ts makes the same choice for the same reason).
 *
 * Ground truth hand-read off 15fps frame strips and confirmed against skeleton
 * overlays on the real video, 2026-10-07. Both clips show a real spike with a
 * ball struck, filmed side-on with a static camera.
 */
const skill = JSON.parse(fs.readFileSync(
  path.join(path.dirname(new URL(import.meta.url).pathname), '..', '..', 'content', 'skills', 'volleyball-spike.json'),
  'utf8',
)) as SkillDefinition;

interface Clip {
  file: string;
  side: 'left' | 'right';
  plant: number;
  contact: number;
  /** Frames either side of hand-read that a phase may land on. */
  tolerance: number;
}

const CLIPS: Clip[] = [
  // Elevate Yourself, B7vbjJ2wQQQ 163.2-167.0s. 228 frames at 59.94fps, close
  // to real time, right-handed.
  { file: 'real-clip-volleyball-spike-side-elevate.json', side: 'right', plant: 58, contact: 129, tolerance: 12 },
  // TORQ, 1_i3aP23WJ4 16-68s. 1559 frames at 29.97fps, roughly 8x slow motion,
  // left-handed, and the only clip where a bystander walks through the
  // foreground. The adversarial one: it inverts the frame rate, the handedness
  // and the playback speed of the clip above, so a detector that has learned
  // any of those from the first fixture fails here.
  // Tolerance scales with the slowdown - 12 frames here would be a far tighter
  // claim than 12 frames on a real-time clip, not a looser one.
  { file: 'real-clip-volleyball-spike-side-lefty-slowmo.json', side: 'left', plant: 64, contact: 1086, tolerance: 82 },
];

function load(file: string): FrameLandmarks[] {
  const raw = JSON.parse(fs.readFileSync(
    path.join(path.dirname(new URL(import.meta.url).pathname), 'fixtures', file),
    'utf8',
  ));
  return raw.frames as FrameLandmarks[];
}

describe.each(CLIPS)('volleyball-spike on $file', (clip) => {
  const analysis = analyzeReferenceClip(load(clip.file), skill.laterality as LateralityConfig, skill);

  it('locates plant and contact within tolerance of the hand-read frames', () => {
    expect(Math.abs(analysis.phases.plant! - clip.plant)).toBeLessThanOrEqual(clip.tolerance);
    expect(Math.abs(analysis.phases.contact! - clip.contact)).toBeLessThanOrEqual(clip.tolerance);
  });

  it('phases are strictly increasing', () => {
    expect(analysis.phases.plant!).toBeLessThan(analysis.phases.contact!);
  });

  it('resolves the declared hitting arm, and is confident about it', () => {
    // Wrist excursion - the signal basketball and tennis use - picks the WRONG
    // arm on this movement: both arms swing up together through the approach,
    // so the non-hitting arm travels just as far. Measured 2026-10-07, it got
    // elevate backwards. Elbow angular velocity separates them cleanly,
    // because only the hitting arm snaps through contact.
    expect(analysis.side).toBe(clip.side);
    expect(analysis.lateralityConfident).toBe(true);
  });

  it('metrics sit inside physically sane bounds', () => {
    // Deliberately wider than the measured spread across the reference clips:
    // this catches a broken measurement, it does not police technique.
    const v = (name: string) => analysis.metrics[name]!.value;
    expect(v('kneeBendAtPlant')).toBeGreaterThan(40);
    expect(v('kneeBendAtPlant')).toBeLessThan(170);
    expect(v('trunkLeanAtPlant')).toBeGreaterThanOrEqual(0);
    expect(v('trunkLeanAtPlant')).toBeLessThan(45);
    // Measured 1.20 to 1.84 torso lengths on the three reference clips. A hip
    // rise under half a torso length is not a jump; over three is a tracking
    // failure, not an athlete.
    expect(v('jumpHeight')).toBeGreaterThan(0.5);
    expect(v('jumpHeight')).toBeLessThan(3);
    expect(v('elbowExtensionAtContact')).toBeGreaterThan(90);
    expect(v('elbowExtensionAtContact')).toBeLessThanOrEqual(180);
    expect(v('reachAtContact')).toBeGreaterThan(1);
    expect(v('reachAtContact')).toBeLessThan(3);
  });

  it('the clip is sagittal, the view the skill declares', () => {
    // Issue #48: tennis declared a view its real clips did not have, and the
    // reference stills were wrong for months. Check it per clip instead.
    expect(Math.abs(analysis.canonicalYawDegrees!)).toBeGreaterThan(45);
  });
});
