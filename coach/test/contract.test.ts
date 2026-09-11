import { describe, expect, it } from 'vitest';
import { groupDiffByPhase, metricInfoFor } from '../src/contract';
import { makeDiff, makeSkill } from './fixtures';

describe('groupDiffByPhase', () => {
  it('orders groups setup -> dip -> release -> followThrough', () => {
    const groups = groupDiffByPhase(makeDiff(), makeSkill().phaseOrder);
    expect(groups.map((g) => g.phase)).toEqual(['setup', 'dip', 'release', 'followThrough']);
  });

  it('puts each metric in its phase group', () => {
    const groups = groupDiffByPhase(makeDiff(), makeSkill().phaseOrder);
    const setup = groups.find((g) => g.phase === 'setup')!;
    expect(setup.diffs.map((d) => d.name).sort()).toEqual(['elbowAngle', 'stanceWidthRatio']);
    const release = groups.find((g) => g.phase === 'release')!;
    expect(release.diffs).toHaveLength(2);
  });

  it('omits a phase with no metrics', () => {
    const diff = makeDiff();
    delete (diff as Record<string, unknown>).kneeBend;
    const groups = groupDiffByPhase(diff, makeSkill().phaseOrder);
    expect(groups.map((g) => g.phase)).not.toContain('dip');
  });
});

describe('metricInfoFor', () => {
  it('reads label and unit off the skill, not a hardcoded table', () => {
    expect(metricInfoFor(makeSkill(), 'elbowAngle')).toEqual({
      name: 'elbowAngle', label: 'Elbow angle', unit: 'deg',
      whyItMatters: "The shooting elbow's angle at setup sets where the ball starts its path. " +
        'Too open and the shot becomes a push from the chest; too closed and there is no room ' +
        'left to extend through the ball.',
    });
  });

  it('throws a pointed error for a metric the skill does not declare', () => {
    // The whole point of this change: a metric the coach cannot describe
    // must fail loudly, not silently yield nothing. The message names the
    // metric AND the skill so a future skill author can act on it, and is
    // specific enough that no other guard could satisfy this assertion.
    expect(() => metricInfoFor(makeSkill(), 'spineTilt')).toThrow(
      /metric "spineTilt" is not declared by skill "basketball-free-throw"/,
    );
  });
});

describe('groupDiffByPhase with a declared phase order', () => {
  it('orders groups by the skillphase order, not a hardcoded one', () => {
    // Reordered (and still covering every phase makeDiff() uses, so this
    // doesn't trip the unknown-phase guard) - proves order comes from the
    // argument, not from a basketball-shaped constant.
    const reordered = { ...makeSkill(), phaseOrder: ['followThrough', 'release', 'dip', 'setup'] };
    const groups = groupDiffByPhase(makeDiff(), reordered.phaseOrder);
    expect(groups.map((g) => g.phase)).toEqual(['followThrough', 'release', 'dip', 'setup']);
  });

  it('throws when a diff names a phase the skill does not declare', () => {
    // Previously this phase was silently dropped, which is how an
    // unmigrated consumer produced empty coaching with no error.
    expect(() => groupDiffByPhase(makeDiff(), ['setup'])).toThrow(
      /diff contains phase "dip", which is not in the skill's phaseOrder/,
    );
  });
});
