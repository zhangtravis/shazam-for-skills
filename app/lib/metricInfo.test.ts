import { describe, expect, it } from 'vitest';
import type { MetricDiff } from './api';
import { groupDiffByPhase, metricInfoFor, type MetricInfo } from './metricInfo';

describe('metricInfoFor', () => {
  const metrics: MetricInfo[] = [
    { name: 'hipRotation', label: 'Hip rotation', unit: 'deg' },
    { name: 'swingTempo', label: 'Swing tempo', unit: 's' },
  ];

  it('returns the matching MetricInfo for a declared name', () => {
    expect(metricInfoFor(metrics, 'hipRotation')).toEqual({ name: 'hipRotation', label: 'Hip rotation', unit: 'deg' });
  });

  it('throws for an undeclared name, with a message only this guard can produce', () => {
    expect(() => metricInfoFor(metrics, 'notARealMetric')).toThrow(
      /^metricInfoFor: metric "notARealMetric" was not served by this skill's content$/,
    );
  });
});

describe('groupDiffByPhase', () => {
  // Deliberately not basketball's canonical order (setup, dip, release,
  // followThrough) - a hardcoded order creeping back in would produce
  // groups in the wrong sequence against this fixture.
  const phaseOrder = ['release', 'followThrough', 'setup'];

  function diff(phase: string): MetricDiff {
    return { phase, userValue: 1, referenceMean: 1, referenceRange: [1, 1], deltaFromMean: 0, inBand: true };
  }

  it('groups by phase in phaseOrder order, omits phases with no diffs, and preserves name/diff pairs', () => {
    const diffs: Record<string, MetricDiff> = {
      hipRotation: diff('setup'),
      swingTempo: diff('release'),
      clubfaceAngle: diff('setup'),
    };

    const groups = groupDiffByPhase(diffs, phaseOrder);

    // 'followThrough' has no matching diff and is omitted entirely; 'release'
    // (which does have a diff) is listed before 'setup' because phaseOrder
    // says so, not because of any hardcoded phase order.
    expect(groups).toEqual([
      { phase: 'release', diffs: [{ name: 'swingTempo', diff: diffs.swingTempo }] },
      {
        phase: 'setup',
        diffs: [
          { name: 'hipRotation', diff: diffs.hipRotation },
          { name: 'clubfaceAngle', diff: diffs.clubfaceAngle },
        ],
      },
    ]);
  });

  it('throws when a diff names a phase phaseOrder does not declare, with a message only this guard can produce', () => {
    // Matches coach/src/contract.ts's groupDiffByPhase behaviour: a phase the
    // diff carries but the skill's phaseOrder does not cover means the diff
    // and the served skill content do not match - render nothing silently is
    // exactly the bug this branch exists to delete (see STATE.md/ADR 0016).
    expect(() => groupDiffByPhase({ hipRotation: diff('backswing') }, phaseOrder)).toThrow(
      /^groupDiffByPhase: diff contains phase "backswing", which is not in this skill's phaseOrder/,
    );
  });
});
