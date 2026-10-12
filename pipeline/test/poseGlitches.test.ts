import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { dropPoseGlitches } from '../src/poseGlitches';
import type { FrameLandmarks, Landmark } from '../src/types';
import phone1015 from './fixtures/real-clip-tennis-forehand-phone-1015.json';

const framesOf = (f: unknown) => (f as { frames: FrameLandmarks[] }).frames;

/** A standing body: shoulders at y=0.3, hips at y=0.5 (torso 0.2), every
 * landmark offset by (dx, dy). */
function body(dx = 0, dy = 0): Landmark[] {
  const pts: Landmark[] = Array.from({ length: 33 }, () => [0.5 + dx, 0.4 + dy, 0, 1] as Landmark);
  const set = (j: number, x: number, y: number) => { pts[j] = [x + dx, y + dy, 0, 1]; };
  set(0, 0.5, 0.2);
  set(11, 0.45, 0.3); set(12, 0.55, 0.3);
  set(13, 0.42, 0.4); set(14, 0.58, 0.4);
  set(15, 0.41, 0.48); set(16, 0.59, 0.48);
  set(23, 0.47, 0.5); set(24, 0.53, 0.5);
  set(25, 0.47, 0.65); set(26, 0.53, 0.65);
  set(27, 0.47, 0.8); set(28, 0.53, 0.8);
  return pts;
}

function clip(images: Landmark[][]): FrameLandmarks[] {
  return images.map((image, frameIdx) => ({
    frameIdx, timestampMs: frameIdx * 33.3, detected: true, image, world: image.map(([x, y, z]) => [x, y, z]),
  })) as FrameLandmarks[];
}

describe('dropPoseGlitches', () => {
  it('drops a single frame whose whole pose jumps away and straight back', () => {
    const frames = clip([body(), body(0.005), body(0.3, 0.1), body(0.01), body(0.015)]);
    const out = dropPoseGlitches(frames);
    expect(out.map((f) => f.detected)).toEqual([true, true, false, true, true]);
    // Undetected, not deleted: frame indices and timestamps stay put, so a
    // phase still names the same video frame.
    expect(out).toHaveLength(frames.length);
    expect(out[2]!.frameIdx).toBe(2);
    expect(out[2]!.timestampMs).toBe(frames[2]!.timestampMs);
  });

  it('keeps an editing cut - a jump that does not come back', () => {
    const frames = clip([body(), body(0.005), body(0.3), body(0.305), body(0.31)]);
    expect(dropPoseGlitches(frames).every((f) => f.detected)).toBe(true);
  });

  it('keeps fast real motion and a left/right label swap', () => {
    const swapped = body().map((_, j, all) => all[j === 0 ? 0 : j % 2 === 1 ? j + 1 : j - 1]!);
    const frames = clip([body(), body(0.04), swapped, body(0.08), body(0.12)]);
    expect(dropPoseGlitches(frames).every((f) => f.detected)).toBe(true);
  });

  it('leaves an input without a glitch untouched (same array contents)', () => {
    const frames = clip([body(), body(0.01), body(0.02)]);
    expect(dropPoseGlitches(frames)).toEqual(frames);
  });

  // Measured 2026-09-18 on the phone forehands in test_vids: 6 of 23 phone
  // clips carry exactly one frame where MediaPipe folds the whole skeleton
  // into a vertical line (hips at the knees) for one frame at the top of the
  // follow-through, then recovers. IMG_1015's is frame 59.
  it('real phone clip IMG_1015: drops frame 59 and nothing else', () => {
    const frames = framesOf(phone1015);
    const out = dropPoseGlitches(frames);
    const dropped = out.filter((f, k) => frames[k]!.detected && !f.detected).map((f) => f.frameIdx);
    expect(dropped).toEqual([59]);
  });

  /**
   * Frames a real fixture genuinely contains a glitch on, so the sweep below
   * can keep asserting an exact set rather than being loosened to "few".
   *
   * volleyball lefty-slowmo f1072: the non-hitting arm is hidden behind the
   * torso at full extension and MediaPipe places its landmarks across the
   * hips. Checked against the rendered frame, 2026-10-07 - the detector is
   * right to drop it, and the neighbouring frames are clean.
   */
  const KNOWN_GLITCHES: Record<string, number[]> = {
    'real-clip-volleyball-spike-side-lefty-slowmo.json': [1072],
  };

  it('drops nothing on any other real-clip fixture beyond the known glitches (7,000+ frames of real motion, cuts and swaps)', () => {
    const dir = path.join(__dirname, 'fixtures');
    const files = fs.readdirSync(dir).filter((f) => f.startsWith('real-clip-') && f.endsWith('.json') && !f.includes('phone-1015'));
    expect(files.length).toBeGreaterThan(20);
    for (const file of files) {
      const raw = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
      const frames: FrameLandmarks[] = Array.isArray(raw) ? raw : raw.frames ?? raw.results ?? [];
      const usable = frames.filter((f) => f && typeof f === 'object' && 'detected' in f);
      if (usable.length < 3) continue;
      const dropped = dropPoseGlitches(usable).filter((f, k) => usable[k]!.detected && !f.detected);
      expect({ file, dropped: dropped.map((f) => f.frameIdx) }).toEqual({ file, dropped: KNOWN_GLITCHES[file] ?? [] });
    }
  });
});
