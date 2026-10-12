import { describe, expect, it } from 'vitest';
import { detectSpike } from '../src/spike';
import type { FrameLandmarks } from '../src/types';
import elevate from './fixtures/real-clip-volleyball-spike-side-elevate.json';
import leftySlowmo from './fixtures/real-clip-volleyball-spike-side-lefty-slowmo.json';

/**
 * Ground truth, read by eye off 15fps frame strips and confirmed against
 * skeleton overlays on the real video, 2026-10-07:
 *
 *   elevate      plant f58  (crouch, both feet down, arms back)
 *                contact f129 (hand on the ball)
 *   lefty-slowmo plant f64  (the clip's own caption reads "Utilize The
 *                Counter Movement Jump" on this frame)
 *                contact f1086 (hand on the ball; f1120 has it gone)
 *
 * The two clips are deliberately unlike each other: one is near real time at
 * 59.94fps and right-handed, the other is roughly 8x slow motion at 29.97fps
 * and left-handed. A detector that reads frame counts rather than shape
 * cannot satisfy both.
 */
const TOLERANCE_FRAMES = 12;

function samplesFrom(fixture: { frames: unknown }): {
  wrist: number[]; hip: number[]; frame: number[];
} {
  const frames = fixture.frames as FrameLandmarks[];
  const wrist: number[] = [], hip: number[] = [], frame: number[] = [];
  frames.forEach((f, i) => {
    const image = f.image as unknown as number[][] | undefined;
    if (!image) return;
    // Up-positive, matching the wristCenterHeightImage / hipCenterHeightImage
    // measurements the skill file declares.
    wrist.push(1 - Math.min(image[15]![1]!, image[16]![1]!));
    hip.push(1 - (image[23]![1]! + image[24]![1]!) / 2);
    frame.push(i);
  });
  return { wrist, hip, frame };
}

describe('detectSpike - one approach jump and hit, located by shape', () => {
  it('elevate (59.94fps, near real time): plant and contact within tolerance of hand-read', () => {
    const { plant, contact } = detectSpike(samplesFrom(elevate));
    expect(Math.abs(plant - 58)).toBeLessThanOrEqual(TOLERANCE_FRAMES);
    expect(Math.abs(contact - 129)).toBeLessThanOrEqual(TOLERANCE_FRAMES);
  });

  it('lefty-slowmo (~8x slow, left-handed): the same declaration locates the same events', () => {
    const { plant, contact } = detectSpike(samplesFrom(leftySlowmo));
    // Tolerance scales with the clip: 12 frames of an 8x-slowed clip is the
    // same moment as ~1.5 frames of a real-time one. Allowing 12 here would be
    // a far tighter claim than the elevate case, not a looser one, so it is
    // scaled by the ratio of the two clips' lengths.
    const scaled = TOLERANCE_FRAMES * (1559 / 228);
    expect(Math.abs(plant - 64)).toBeLessThanOrEqual(scaled);
    expect(Math.abs(contact - 1086)).toBeLessThanOrEqual(scaled);
  });

  it('phases come out strictly in order on both clips', () => {
    for (const fixture of [elevate, leftySlowmo]) {
      const { plant, contact } = detectSpike(samplesFrom(fixture));
      expect(plant).toBeLessThan(contact);
    }
  });

  it('neither phase collapses onto an end of the clip', () => {
    // A phase sitting on frame 0 or the last frame usually means a walk that
    // never stopped, which looks located but is only clamped. This is the
    // check that would have caught the `landing` phase that was dropped.
    for (const fixture of [elevate, leftySlowmo]) {
      const detected = samplesFrom(fixture).frame;
      const { plant, contact } = detectSpike(samplesFrom(fixture));
      expect(plant).toBeGreaterThan(detected[0]!);
      expect(contact).toBeLessThan(detected[detected.length - 1]!);
    }
  });

  it('is unchanged by playback rate: dropping every other frame moves nothing', () => {
    // Same motion, half the samples - which is exactly what a slow-motion
    // clip is relative to a real-time one. A frame-count window would shift
    // the result; a shape-based search must not.
    const full = samplesFrom(elevate);
    const half = {
      wrist: full.wrist.filter((_, i) => i % 2 === 0),
      hip: full.hip.filter((_, i) => i % 2 === 0),
      frame: full.frame.filter((_, i) => i % 2 === 0),
    };
    // Both carry `frame`, so both answers are already in original frame
    // numbers and compare directly.
    const a = detectSpike(full);
    const b = detectSpike(half);
    // 8 frames at 59.94fps is 0.13s. The crouch bottom is a genuine plateau on
    // this clip - hip height varies by 0.02 of a 0.26 range between f48 and
    // f60 - so which frame inside it wins is not meaningful, and the test says
    // so rather than pinning a number that would make a reader think it is.
    expect(Math.abs(b.plant - a.plant)).toBeLessThanOrEqual(8);
    expect(Math.abs(b.contact - a.contact)).toBeLessThanOrEqual(8);
  });

  it('refuses a series too short to hold a jump instead of returning frame 0', () => {
    expect(() => detectSpike({ wrist: [0.5, 0.6], hip: [0.2, 0.2], frame: [0, 1] }))
      .toThrow(/detectSpike: need at least/);
  });
});
