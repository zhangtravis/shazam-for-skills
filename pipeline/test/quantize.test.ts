import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { analyzeAttempt } from '../src/analyzeAttempt';
import { LANDMARK_DECIMALS, quantizeLandmarks } from '../src/quantize';
import type { FrameLandmarks, LateralityConfig, ToleranceProfile } from '../src/types';

const FIXTURES = new URL('./fixtures/', import.meta.url);
const SKILL_BY_PREFIX: Array<[string, string]> = [
  ['real-clip-free-throw', 'basketball-free-throw'],
  ['real-clip-golf', 'golf-iron-swing'],
  ['real-clip-tennis-backhand', 'tennis-backhand-one-handed'],
  ['real-clip-tennis-forehand', 'tennis-forehand'],
  ['real-clip-volleyball-spike', 'volleyball-spike'],
];

function loadFrames(file: string): FrameLandmarks[] {
  const parsed = JSON.parse(readFileSync(new URL(file, FIXTURES), 'utf8'));
  return Array.isArray(parsed) ? parsed : (parsed.frames ?? parsed.results);
}

function loadSkill(id: string) {
  return JSON.parse(readFileSync(new URL(`../../content/skills/${id}.json`, import.meta.url), 'utf8'));
}

// Every metric gets a band that cannot reject it, so the comparison below is
// about what quantization does to the measurement, not about any real band.
const ANY_BAND = new Proxy({}, {
  get: () => ({ phase: 'any', mean: 0, range: [-1e9, 1e9], nClips: 5, confidence: 'high' }),
}) as ToleranceProfile;

const realClips = readdirSync(FIXTURES).filter((file) => file.startsWith('real-clip-')).sort();

describe('quantizeLandmarks', () => {
  it('rounds image and world coordinates, and leaves undetected frames alone', () => {
    const frames: FrameLandmarks[] = [
      { frameIdx: 0, timestampMs: 0, detected: true, image: [[0.4761158525943756, 0.31249, -0.2423246, 0.99940037]], world: [[-0.123456789, 0.00004999, 1.99995]] },
      { frameIdx: 1, timestampMs: 33, detected: false },
    ];
    expect(quantizeLandmarks(frames)).toEqual([
      { frameIdx: 0, timestampMs: 0, detected: true, image: [[0.4761, 0.3125, -0.2423, 0.9994]], world: [[-0.1235, 0, 2]] },
      { frameIdx: 1, timestampMs: 33, detected: false },
    ]);
  });

  // The app, api/ and the store all apply it, so a second pass must be a no-op.
  it('is idempotent', () => {
    const frames = quantizeLandmarks(loadFrames('real-clip-free-throw-right.json'));
    expect(quantizeLandmarks(frames)).toEqual(frames);
  });

  it(`keeps ${LANDMARK_DECIMALS} decimal places, never more`, () => {
    const text = JSON.stringify(quantizeLandmarks(loadFrames('real-clip-golf-dtl-rory.json')));
    expect(text).not.toMatch(new RegExp(`\\d\\.\\d{${LANDMARK_DECIMALS + 1}}`));
  });

  it('at least halves the serialized size across the real clips', () => {
    let raw = 0;
    let quantized = 0;
    let measured = 0;
    for (const file of realClips) {
      const frames = loadFrames(file);
      const before = JSON.stringify(frames);
      const after = JSON.stringify(quantizeLandmarks(frames));
      // Fixtures pulled out of the database (the `-ref-` tennis clips) were
      // quantized on the way in, so re-quantizing them is a no-op by design.
      // Counting them would measure how many such fixtures exist, not what
      // quantization does to raw extractor output.
      if (after.length === before.length) continue;
      measured++;
      raw += before.length;
      quantized += after.length;
    }
    expect(measured).toBeGreaterThan(10);
    expect(quantized / raw).toBeLessThan(0.5);
  });

  // The precision choice is only safe if no analysis result moves. Real,
  // noisy clips from every skill: these are what a phase tie-break would flip
  // on, and 3 decimal places did flip 4 of them.
  describe.each(realClips)('%s analyzes the same after quantization', (file) => {
    it('same validity, side and phase frames; metrics within 0.05', () => {
      const skillId = SKILL_BY_PREFIX.find(([prefix]) => file.startsWith(prefix))![1];
      const skill = loadSkill(skillId);
      const frames = loadFrames(file);
      const laterality = skill.laterality as LateralityConfig;

      const before = analyzeAttempt(frames, ANY_BAND, laterality, skill);
      const after = analyzeAttempt(quantizeLandmarks(frames), ANY_BAND, laterality, skill);

      expect(after.valid).toBe(before.valid);
      if (!before.valid || !after.valid) {
        expect(after).toEqual(before);
        return;
      }
      expect(after.side).toBe(before.side);
      expect(after.phases).toEqual(before.phases);
      for (const [name, metric] of Object.entries(before.metrics)) {
        expect(Math.abs(after.metrics[name]!.value - metric.value), name).toBeLessThan(0.05);
      }
    });
  });
});
