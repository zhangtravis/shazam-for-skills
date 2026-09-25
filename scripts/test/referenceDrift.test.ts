import { describe, it, expect } from 'vitest';
import type { Phases } from 'pipeline';
import { changedMetrics, changedPhases, referenceChanges } from '../referenceDrift';

const phases = (o: Record<string, number>) => o as unknown as Phases;
const features = (o: Record<string, number>) =>
  Object.fromEntries(Object.entries(o).map(([name, value]) => [name, { phase: 'contact', value }]));

describe('changedPhases', () => {
  it('is empty when every phase re-derives to the stored index', () => {
    expect(changedPhases(phases({ ready: 3, contact: 46 }), phases({ ready: 3, contact: 46 }))).toEqual([]);
  });

  it('names the phase and both indices when one moves', () => {
    expect(changedPhases(phases({ contact: 46 }), phases({ contact: 52 }))).toEqual(['contact 52->46']);
  });

  it('treats a row with no stored phases as fully changed', () => {
    expect(changedPhases(phases({ ready: 1, contact: 2 }), null)).toEqual(['ready', 'contact']);
  });
});

describe('changedMetrics', () => {
  it('is empty when the stored features match', () => {
    expect(changedMetrics(features({ elbowAngleAtContact: 112.11 }), features({ elbowAngleAtContact: 112.11 }))).toEqual([]);
  });

  it('reports a newly declared metric, which is what phase comparison alone missed', () => {
    // The 2026-09-17 case: phases identical, skill file now declares two more
    // metrics, and the stored row carries neither - so `rebuild-band` would
    // have produced a band without them while the run reported "unchanged".
    expect(
      changedMetrics(
        features({ elbowAngleAtContact: 112.11, elbowAngleAtTop: 155.5, followThroughHeight: 1.34 }),
        features({ elbowAngleAtContact: 112.11 }),
      ),
    ).toEqual(['+elbowAngleAtTop', '+followThroughHeight']);
  });

  it('reports a metric that is no longer declared', () => {
    expect(changedMetrics(features({ a: 1 }), features({ a: 1, b: 2 }))).toEqual(['-b']);
  });

  it('reports a value that moved, with both numbers', () => {
    expect(changedMetrics(features({ a: 130.5 }), features({ a: 112.1 }))).toEqual(['a 112.10->130.50']);
  });

  it('ignores a last-bit float difference rather than rewriting every row', () => {
    expect(changedMetrics(features({ a: 1.0000000001 }), features({ a: 1 }))).toEqual([]);
  });

  it('treats a row with no stored features as gaining every metric', () => {
    expect(changedMetrics(features({ a: 1, b: 2 }), null)).toEqual(['+a', '+b']);
  });
});

describe('reference release gate', () => {
  it('blocks metric drift even when every phase is unchanged', () => {
    expect(referenceChanges(
      { phases: phases({ contact: 46 }), metrics: features({ elbow: 139.39 }) },
      { key_frames: phases({ contact: 46 }), features: features({ elbow: 112.11 }) },
    )).toEqual(['elbow 112.11->139.39']);
  });
  it('accepts matching calibration', () => {
    expect(referenceChanges(
      { phases: phases({ contact: 46 }), metrics: features({ elbow: 139.39 }) },
      { key_frames: phases({ contact: 46 }), features: features({ elbow: 139.39 }) },
    )).toEqual([]);
  });
  it('blocks missing stored calibration', () => {
    expect(referenceChanges(
      { phases: phases({ contact: 46 }), metrics: features({ elbow: 139.39 }) },
      { key_frames: null, features: null },
    )).toEqual(['contact', '+elbow']);
  });
});

it('blocks a removed phase rather than overlooking stored calibration', () => {
  expect(changedPhases(phases({}), phases({ contact: 46 }))).toEqual(['contact 46->undefined']);
});
it.each([null, {}, { value: NaN }])('blocks an invalid stored metric: %j', (invalid) => {
  expect(changedMetrics(features({ elbow: 139 }), { elbow: invalid })).toHaveLength(1);
});
