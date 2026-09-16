import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { findUnsupportedSkillFeatures, type AnalysisDefinition } from '../src/skillCompatibility';
import type { SkillDefinition } from '../src/skill';
import type { LateralityConfig } from '../src/laterality';

const skillsDir = path.join(path.dirname(new URL(import.meta.url).pathname), '..', '..', 'content', 'skills');

function loadShippedSkill(file: string): SkillDefinition {
  return JSON.parse(fs.readFileSync(path.join(skillsDir, file), 'utf8')) as SkillDefinition;
}

function analysisPart(skill: SkillDefinition): AnalysisDefinition {
  return { frameSignals: skill.frameSignals, phases: skill.phases, metrics: skill.metrics, validity: skill.validity };
}

const forehand = loadShippedSkill('tennis-forehand.json');

describe('findUnsupportedSkillFeatures', () => {
  // The guard is only safe to put in front of the app if it never blocks a
  // skill this same pipeline can analyze. Every shipped skill file is checked,
  // so adding a new key to a skill without teaching this module about it
  // fails here, in the same commit, not on a phone.
  it.each(fs.readdirSync(skillsDir).filter((file) => file.endsWith('.json')))(
    'accepts shipped skill %s',
    (file) => {
      const skill = loadShippedSkill(file);
      expect(findUnsupportedSkillFeatures(analysisPart(skill), skill.laterality as LateralityConfig)).toEqual([]);
    },
  );

  // The real 2026-09-15 failure: a TestFlight build from before 6cf26f5 got
  // tennis-forehand.json's new frame signal from the redeployed API.
  it('names a measurement function this pipeline does not have', () => {
    const definition = analysisPart(forehand);
    definition.frameSignals = [...definition.frameSignals, { name: 'future', fn: 'racketFaceAngle' }];

    expect(findUnsupportedSkillFeatures(definition, forehand.laterality as LateralityConfig)).toEqual([
      'frameSignals["future"].fn "racketFaceAngle"',
    ]);
  });

  it('names a phase strategy this pipeline does not have', () => {
    const definition = analysisPart(forehand);
    definition.phases = [{ name: 'serveToss', strategy: 'serve_toss_peak' }];

    expect(findUnsupportedSkillFeatures(definition, forehand.laterality as LateralityConfig)).toContain(
      'phases["serveToss"].strategy "serve_toss_peak"',
    );
  });

  it('names a laterality model or signal this pipeline does not have', () => {
    const laterality = {
      model: 'grip_detection',
      limbSet: 'arms',
      signal: 'racket_blur',
      landmark: 'wrist',
      signals: ['excursion', 'racket_blur'],
    } as unknown as LateralityConfig;

    expect(findUnsupportedSkillFeatures(analysisPart(forehand), laterality)).toEqual([
      'laterality.model "grip_detection"',
      'laterality.signal "racket_blur"',
      'laterality.signals "racket_blur"',
    ]);
  });

  // An old pipeline IGNORES a key it does not know rather than throwing -
  // e.g. `laterality.signals` before 6cf26f5 silently fell back to the single
  // signal that picked the wrong racket arm. Unknown keys are the only trace
  // such a feature leaves, so they are reported like unknown names.
  it('names keys this pipeline would silently ignore', () => {
    const definition = analysisPart(forehand);
    definition.validity = { ...definition.validity, requiresBall: true } as AnalysisDefinition['validity'];
    definition.frameSignals = [{ ...definition.frameSignals[0]!, smoothing: 3 } as never, ...definition.frameSignals.slice(1)];
    definition.phases = [{ ...definition.phases[0]!, fallback: 'first' } as never, ...definition.phases.slice(1)];
    definition.metrics = [{ ...definition.metrics[0]!, weight: 2 } as never, ...definition.metrics.slice(1)];
    const laterality = { ...(forehand.laterality as LateralityConfig), hysteresis: 0.2 } as LateralityConfig;

    expect(findUnsupportedSkillFeatures(definition, laterality)).toEqual([
      `frameSignals["${definition.frameSignals[0]!.name}"] key "smoothing"`,
      `phases["${definition.phases[0]!.name}"] key "fallback"`,
      `metrics["${definition.metrics[0]!.name}"] key "weight"`,
      'validity key "requiresBall"',
      'laterality key "hysteresis"',
    ]);
  });

  it('accepts a skill with no validity block', () => {
    const definition = { ...analysisPart(forehand), validity: undefined };

    expect(findUnsupportedSkillFeatures(definition, forehand.laterality as LateralityConfig)).toEqual([]);
  });

  // The definition arrives over the network; a malformed one must come back
  // as a report, not a TypeError from inside the guard itself.
  it('reports a missing laterality config instead of crashing on it', () => {
    expect(findUnsupportedSkillFeatures(analysisPart(forehand), undefined as never)).toEqual(['laterality (missing)']);
  });
});
