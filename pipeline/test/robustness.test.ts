import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { analyzeReferenceClip } from '../src/analyzeReferenceClip';
import { analyzeAttempt } from '../src/analyzeAttempt';
import { buildToleranceProfile } from '../src/diff';
import type { FrameLandmarks, LateralityConfig } from '../src/types';
import type { SkillDefinition } from '../src/skill';

// The same real clips, recorded worse: at half the frame rate, at three times
// it (interpolated), with detections knocked out singly or in bursts of up to
// four frames (motion blur, occlusion), and as two takes spliced together.
// Every one of these broke something before 2026-09-15 - a golfer's
// handedness flipped when blur dropped frames of the downswing, a short clip
// lost the racket-arm signal, a high-frame-rate swing anchored after impact.
// Expected: the same key events (scaled to the new frame rate, within a
// couple of frames of drift), the same side, the same accept/reject verdict.

const fixture = (name: string): FrameLandmarks[] => {
  const j = JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
  return Array.isArray(j) ? j : j.frames ?? j.results;
};
const skillFile = (id: string) => JSON.parse(readFileSync(new URL(`../../content/skills/${id}.json`, import.meta.url), 'utf8')) as SkillDefinition;

let seed = 1;
const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
const undetected = (f: FrameLandmarks): FrameLandmarks => ({ ...f, detected: false, image: null, world: null } as unknown as FrameLandmarks);
const renumber = (frames: FrameLandmarks[]) => frames.map((f, i) => ({ ...f, frameIdx: i }));

const perturbations: { name: string; apply: (f: FrameLandmarks[]) => FrameLandmarks[]; frameScale: number; slack: number }[] = [
  { name: 'half the frame rate', apply: (f) => renumber(f.filter((_, i) => i % 2 === 0)), frameScale: 0.5, slack: 3 },
  {
    name: 'three times the frame rate',
    apply: (f) => {
      const out: FrameLandmarks[] = [];
      f.forEach((a, i) => {
        out.push(a);
        const b = f[i + 1];
        if (!b) return;
        for (const t of [1 / 3, 2 / 3]) {
          if (!a.image || !b.image || !a.world || !b.world) { out.push(undetected(a)); continue; }
          out.push({
            ...a,
            timestampMs: a.timestampMs + t * (b.timestampMs - a.timestampMs),
            image: a.image.map((p, j) => p.map((v, q) => v + t * (b.image![j]![q]! - v))) as never,
            world: a.world.map((p, j) => p.map((v, q) => v + t * (b.world![j]![q]! - v))) as never,
          });
        }
      });
      return renumber(out);
    },
    frameScale: 3,
    // 4 real frames: a golf finish is where the pose settles, which has no
    // sharp edge to land on at any frame rate.
    slack: 12,
  },
  { name: '10% of detections missed', apply: (f) => { seed = 7; return f.map((x) => (rnd() < 0.1 ? undetected(x) : x)); }, frameScale: 1, slack: 3 },
  {
    name: 'dropout bursts of 1-4 frames',
    apply: (f) => {
      seed = 13;
      const out = f.slice();
      for (let i = 0; i < out.length; i++) {
        if (rnd() >= 0.05) continue;
        const len = 1 + Math.floor(rnd() * 4);
        for (let k = 0; k < len && i + k < out.length; k++) out[i + k] = undetected(out[i + k]!);
      }
      return out;
    },
    frameScale: 1,
    slack: 3,
  },
];

const clips = [
  { skill: 'golf-iron-swing', fixture: 'real-clip-golf-organic-9725' },
  { skill: 'golf-iron-swing', fixture: 'real-clip-golf-organic-9726' },
  { skill: 'golf-iron-swing', fixture: 'real-clip-golf-organic-9733' },
  { skill: 'tennis-forehand', fixture: 'real-clip-tennis-forehand-nadal' },
  { skill: 'tennis-backhand-one-handed', fixture: 'real-clip-tennis-backhand-federer-b' },
  { skill: 'basketball-free-throw', fixture: 'real-clip-free-throw-right2' },
  { skill: 'basketball-free-throw', fixture: 'real-clip-free-throw-right3' },
];

describe('key events survive worse recordings of real clips', () => {
  for (const c of clips) {
    const skill = skillFile(c.skill);
    const laterality = skill.laterality as LateralityConfig;
    const frames = fixture(c.fixture);
    const base = analyzeReferenceClip(frames, laterality, skill);
    const profile = buildToleranceProfile([base.metrics], Object.fromEntries(skill.metrics.map((m) => [m.name, m.tolerance])) as never);
    const baseValid = analyzeAttempt(frames, profile, laterality, skill).valid;

    for (const p of perturbations) {
      it(`${c.fixture}: ${p.name}`, () => {
        const worse = p.apply(frames);
        const a = analyzeReferenceClip(worse, laterality, skill);
        expect(a.side).toBe(base.side);
        for (const [phase, frame] of Object.entries(base.phases)) {
          expect(Math.abs(a.phases[phase]! - frame * p.frameScale), phase).toBeLessThanOrEqual(p.slack);
        }
        expect(analyzeAttempt(worse, profile, laterality, skill).valid).toBe(baseValid);
      });
    }

    it(`${c.fixture}: two takes spliced back to back`, () => {
      const last = frames[frames.length - 1]!.timestampMs;
      const twice = renumber([...frames, ...frames.map((f) => ({ ...f, timestampMs: f.timestampMs + last + 33 }))]);
      const a = analyzeReferenceClip(twice, laterality, skill);
      expect(a.side).toBe(base.side);
      const offset = a.phases[skill.phaseOrder[skill.phaseOrder.length - 1]!]! >= frames.length ? frames.length : 0;
      for (const [phase, frame] of Object.entries(base.phases)) expect(a.phases[phase], phase).toBe(frame + offset);
    });
  }
});
