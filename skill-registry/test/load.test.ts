import { describe, expect, it } from 'vitest';
import { loadSkill, listSkillIds, validateSkill } from '../src/load';

describe('skill registry', () => {
  it('lists the skills present on disk', () => {
    expect(listSkillIds()).toContain('basketball-free-throw');
  });

  it('loads a skill by id', () => {
    expect(loadSkill('basketball-free-throw').name).toBe('Basketball Free Throw');
  });

  it('throws a pointed error for an unknown id', () => {
    expect(() => loadSkill('no-such-skill')).toThrow(/no skill file for "no-such-skill"/);
  });

  it('rejects a metric whose phase is not declared', () => {
    expect(() => validateSkill({
      ...loadSkill('basketball-free-throw'),
      metrics: [{ name: 'x', label: 'X', unit: 'deg', phase: 'nope', signal: 'elbowAngle',
                  tolerance: { tolerance: 1, ceiling: 2, min: 0 } }],
    })).toThrow(/phase "nope" is not declared/);
  });

  it('rejects a tolerance whose ceiling is below its tolerance', () => {
    const s = loadSkill('basketball-free-throw');
    expect(() => validateSkill({
      ...s,
      metrics: [{ ...s.metrics[0]!, tolerance: { tolerance: 25, ceiling: 10, min: 0 } }],
    })).toThrow(/ceiling .* below .* tolerance/);
  });

  it('rejects a metric whose signal is not declared', () => {
    expect(() => validateSkill({
      ...loadSkill('basketball-free-throw'),
      metrics: [{ name: 'x', label: 'X', unit: 'deg', phase: 'setup', signal: 'notASignal',
                  tolerance: { tolerance: 1, ceiling: 2, min: 0 } }],
    })).toThrow(/metric "x" signal "notASignal" is not declared/);
  });

  it('rejects a frame signal whose fn is not a known measurement', () => {
    expect(() => validateSkill({
      ...loadSkill('basketball-free-throw'),
      frameSignals: [{ name: 'wristY', fn: 'notAKnownFn' }],
    })).toThrow(/frameSignal "wristY" fn "notAKnownFn" is not a known measurement/);
  });

  it('rejects a phase whose strategy is not known', () => {
    expect(() => validateSkill({
      ...loadSkill('basketball-free-throw'),
      phases: [{ name: 'release', strategy: 'notAKnownStrategy' }],
    })).toThrow(/phase "release" strategy "notAKnownStrategy" is not a known strategy/);
  });

  it('rejects a non-"s"-unit metric with no visibility', () => {
    expect(() => validateSkill({
      ...loadSkill('basketball-free-throw'),
      metrics: [{ name: 'x', label: 'X', unit: 'deg', phase: 'setup', signal: 'elbowAngle',
                  tolerance: { tolerance: 1, ceiling: 2, min: 0 } }],
    })).toThrow(/metric "x" has unit "deg" but no visibility/);
  });

  it('rejects a metric whose visibility is not a declared frame signal', () => {
    expect(() => validateSkill({
      ...loadSkill('basketball-free-throw'),
      metrics: [{ name: 'x', label: 'X', unit: 'deg', phase: 'setup', signal: 'elbowAngle',
                  visibility: 'notASignal', tolerance: { tolerance: 1, ceiling: 2, min: 0 } }],
    })).toThrow(/metric "x" visibility "notASignal" is not declared/);
  });

  it('rejects a referenceView that is neither coronal nor sagittal', () => {
    expect(() => validateSkill({
      ...loadSkill('basketball-free-throw'),
      referenceView: 'diagonal',
    } as any)).toThrow(/referenceView must be "coronal" or "sagittal", got "diagonal"/);
  });

  it('accepts a skill with no referenceView declared', () => {
    const { referenceView: _referenceView, ...rest } = loadSkill('basketball-free-throw');
    expect(() => validateSkill(rest as any)).not.toThrow();
  });

  it('accepts a declared referenceView of "coronal" or "sagittal"', () => {
    const skill = loadSkill('basketball-free-throw');
    expect(() => validateSkill({ ...skill, referenceView: 'coronal' })).not.toThrow();
    expect(() => validateSkill({ ...skill, referenceView: 'sagittal' })).not.toThrow();
  });

  it('rejects a validity.armRaiseSignal that is not a declared frame signal', () => {
    expect(() => validateSkill({
      ...loadSkill('basketball-free-throw'),
      validity: { armRaiseSignal: 'notASignal' },
    })).toThrow(/validity\.armRaiseSignal "notASignal" is not declared/);
  });

  it('accepts a skill whose validity.armRaiseSignal names a declared frame signal', () => {
    const skill = loadSkill('basketball-free-throw');
    expect(() => validateSkill({ ...skill, validity: { armRaiseSignal: 'wristY' } })).not.toThrow();
  });

  it('accepts a skill with no validity block at all', () => {
    const { validity: _validity, ...rest } = loadSkill('basketball-free-throw');
    expect(() => validateSkill(rest as any)).not.toThrow();
  });
});
