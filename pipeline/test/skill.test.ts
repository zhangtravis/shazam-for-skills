import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { SkillDefinition } from '../src/skill';

const file = path.join(
  path.dirname(new URL(import.meta.url).pathname),
  '..', '..', 'content', 'skills', 'basketball-free-throw.json',
);

describe('basketball-free-throw.json', () => {
  const skill = JSON.parse(fs.readFileSync(file, 'utf8')) as SkillDefinition;

  it('declares the six contract metrics', () => {
    expect(skill.metrics.map((m) => m.name).sort()).toEqual([
      'elbowAngle', 'elbowFlare', 'followThroughHold',
      'kneeBend', 'releaseElbowExtension', 'stanceWidthRatio',
    ]);
  });

  // phases[] is in RESOLUTION order (release first: dip and setup are located
  // backward from it). phaseOrder is the display order the coach renders in.
  it('declares phases in resolution order', () => {
    expect(skill.phases.map((p) => p.name)).toEqual(['release', 'dip', 'setup', 'followThrough']);
  });

  it('declares the display order separately', () => {
    expect(skill.phaseOrder).toEqual(['setup', 'dip', 'release', 'followThrough']);
  });

  it('every metric references a declared phase, signal, and visibility signal', () => {
    const phases = new Set(skill.phases.map((p) => p.name));
    const signals = new Set(skill.frameSignals.map((s) => s.name));
    for (const m of skill.metrics) {
      expect(phases.has(m.phase), `${m.name} phase ${m.phase}`).toBe(true);
      expect(signals.has(m.signal), `${m.name} signal ${m.signal}`).toBe(true);
      if (m.visibility) {
        expect(signals.has(m.visibility), `${m.name} visibility ${m.visibility}`).toBe(true);
      }
    }
  });

  // R5: metrics.ts:91-94 calls bestVisibleFrameNear(features, phases.X, key)
  // with a SPECIFIC visibility key per metric - not just "some declared
  // signal" (the membership check above). A wrong key here would sample the
  // wrong frame and shift basketball's numbers, so pin the exact table.
  it('sets visibility to match metrics.ts:91-94 exactly', () => {
    const byName = Object.fromEntries(skill.metrics.map((m) => [m.name, m.visibility]));
    expect(byName).toEqual({
      elbowAngle: 'armVisibility',
      stanceWidthRatio: 'stanceVisibility',
      kneeBend: 'legVisibility',
      elbowFlare: 'armVisibility',
      releaseElbowExtension: 'armVisibility',
      followThroughHold: undefined,
    });
  });

  it('carries every tolerance from the old skills.json unchanged', () => {
    const byName = Object.fromEntries(skill.metrics.map((m) => [m.name, m.tolerance]));
    expect(byName.elbowAngle).toEqual({ tolerance: 10, ceiling: 25, min: 0, max: 180 });
    expect(byName.followThroughHold).toEqual({ tolerance: 0.15, ceiling: 0.35, min: 0 });
  });
});
