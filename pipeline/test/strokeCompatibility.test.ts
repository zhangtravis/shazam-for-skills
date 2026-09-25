import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { analyzeReferenceClip } from '../src/analyzeReferenceClip';
import type { SkillDefinition } from '../src/skill';
import type { LateralityConfig } from '../src/laterality';
const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));

describe('production v1 tennis definitions on a newer phone pipeline', () => {
  it.each([
    ['tennis-forehand', 'real-clip-tennis-forehand-nadal', { ready: 0, backswingTop: 145, contact: 181, finish: 238 }],
    ['tennis-backhand-one-handed', 'real-clip-tennis-backhand-federer-a', { ready: 4, backswingTop: 4, contact: 25, finish: 61 }],
  ] as const)('preserves %s phases measured with production commit a59a0b7', (id, clip, phases) => {
    const skill = fixture(`${id}-production-v1`) as SkillDefinition;
    const data = fixture(clip);
    expect(analyzeReferenceClip(data.frames ?? data.results, skill.laterality as LateralityConfig, skill).phases).toEqual(phases);
  });
});

describe('v2 stroke declarations', () => {
  it.each(['forward', 'shoulderYaw'])('rejects a missing %s instead of falling back to legacy geometry', (signal) => {
    const skill = JSON.parse(readFileSync(new URL('../../content/skills/tennis-forehand.json', import.meta.url), 'utf8')) as SkillDefinition;
    for (const phase of skill.phases) delete phase.params![signal];
    const data = fixture('real-clip-tennis-forehand-nadal');
    expect(() => analyzeReferenceClip(data.frames, skill.laterality as LateralityConfig, skill)).toThrow(`"${signal}" must name a declared frame signal`);
  });
});
