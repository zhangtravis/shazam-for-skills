import { describe, expect, it } from 'vitest';
import { groupDiffByPhase } from '../src/contract';
import { makeDiff } from './fixtures';

describe('groupDiffByPhase', () => {
  it('orders groups setup -> dip -> release -> followThrough', () => {
    const groups = groupDiffByPhase(makeDiff());
    expect(groups.map((g) => g.phase)).toEqual(['setup', 'dip', 'release', 'followThrough']);
  });

  it('puts each metric in its phase group', () => {
    const groups = groupDiffByPhase(makeDiff());
    const setup = groups.find((g) => g.phase === 'setup')!;
    expect(setup.diffs.map((d) => d.name).sort()).toEqual(['elbowAngle', 'stanceWidthRatio']);
    const release = groups.find((g) => g.phase === 'release')!;
    expect(release.diffs).toHaveLength(2);
  });

  it('omits a phase with no metrics', () => {
    const diff = makeDiff();
    delete (diff as Record<string, unknown>).kneeBend;
    const groups = groupDiffByPhase(diff);
    expect(groups.map((g) => g.phase)).not.toContain('dip');
  });
});
