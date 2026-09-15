import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { analyzeReferenceClip } from '../src/analyzeReferenceClip';
import type { FrameLandmarks } from '../src/types';
import type { SkillDefinition } from '../src/skill';
import { BASKETBALL_LATERALITY_CONFIG } from './fixtures';
import right2 from './fixtures/real-clip-free-throw-right2.json';
import right3 from './fixtures/real-clip-free-throw-right3.json';
import topRight from './fixtures/real-clip-free-throw-woman-top-right.json';
import womanLeft3 from './fixtures/real-clip-free-throw-woman-left3.json';

const skill = JSON.parse(readFileSync(new URL('../../content/skills/basketball-free-throw.json', import.meta.url), 'utf8')) as SkillDefinition;

// Setup and dip from shot.ts, checked frame by frame against the source video
// with the skeleton drawn on (2026-09-15). The first three shooters bounce the
// ball before shooting; the old chain put setup AND dip on the dribble, with
// the ball on the floor (#41). Tolerance 4 frames at 30fps.
describe('free-throw setup and dip on real clips', () => {
  const cases = [
    // Ball gathered at the waist, legs straight; knees deepest as the ball
    // climbs to the set point. Old chain: 15 / 24, mid-dribble.
    { name: 'right2 (dribbles first, #41)', frames: right2, setup: 33, dip: 43, release: 53 },
    { name: 'right3 (dribbles first)', frames: right3, setup: 44, dip: 64, release: 85 },
    // Filmed from overhead. Old chain: setup = dip = 26, ball on the floor.
    { name: 'woman-top-right (overhead, dribbles first)', frames: topRight, setup: 32, dip: 60, release: 83 },
    // Classic ball-low dip; knees keep bending as the ball starts up.
    { name: 'woman-left3', frames: womanLeft3, setup: 65, dip: 83, release: 95 },
  ];
  for (const c of cases) {
    it(c.name, () => {
      const a = analyzeReferenceClip(c.frames as unknown as FrameLandmarks[], BASKETBALL_LATERALITY_CONFIG, skill);
      expect(Math.abs(a.phases.setup - c.setup)).toBeLessThanOrEqual(4);
      expect(Math.abs(a.phases.dip - c.dip)).toBeLessThanOrEqual(4);
      expect(a.phases.release).toBe(c.release);
      expect(a.phases.setup).toBeLessThan(a.phases.dip);
      // The dip is a real knee bend, not standing legs.
      expect(a.metrics.kneeBend!.value).toBeLessThan(140);
    });
  }
});
