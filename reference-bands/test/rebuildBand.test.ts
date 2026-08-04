import { describe, expect, it } from 'vitest';
import type { ContractMetrics } from 'pipeline';
import { rebuildReferenceBand } from '../src/rebuildBand';

/** A ContractMetrics where every metric carries the same value, so a test can
 * say "this clip measured 90" and reason about the resulting band directly. */
function metricsAt(value: number): ContractMetrics {
  return {
    elbowAngle: { phase: 'setup', value },
    stanceWidthRatio: { phase: 'setup', value },
    kneeBend: { phase: 'dip', value },
    elbowFlare: { phase: 'release', value },
    releaseElbowExtension: { phase: 'release', value },
    followThroughHold: { phase: 'followThrough', value },
  };
}

const TOLERANCES = {
  elbowAngle: { tolerance: 10, ceiling: 25, min: 0, max: 180 },
  stanceWidthRatio: { tolerance: 0.15, ceiling: 0.35, min: 0 },
  kneeBend: { tolerance: 10, ceiling: 25, min: 0, max: 180 },
  elbowFlare: { tolerance: 5, ceiling: 12, min: 0, max: 180 },
  releaseElbowExtension: { tolerance: 8, ceiling: 20, min: 0, max: 180 },
  followThroughHold: { tolerance: 0.15, ceiling: 0.35, min: 0 },
} as const;

interface FakeClip {
  id: string;
  source: string | null;
  value: number;
}

/** Stands in for SupabaseStore. Not a mock of behaviour we then assert on -
 * the assertions are all about the band this produces, which is real
 * `buildToleranceProfile` output over real ContractMetrics. */
function fakeStore(clips: FakeClip[]) {
  const upserts: Array<{ skill: string; metrics: any; sourceExtractionIds: string[] }> = [];
  return {
    upserts,
    async getLatestPoseExtractionsForSkill() {
      return clips.map((c) => ({
        id: `extraction-${c.id}`,
        clip_id: c.id,
        features: metricsAt(c.value),
        clip: { id: c.id, source: c.source, label: c.id },
      }));
    },
    async upsertReferenceBand(input: any) {
      upserts.push(input);
      return { id: 'band-1', skill: input.skill, metrics: input.metrics };
    },
  };
}

describe('rebuildReferenceBand', () => {
  it('builds the band from every synthetic clip', async () => {
    const store = fakeStore([
      { id: 'a', source: 'synthetic', value: 80 },
      { id: 'b', source: 'synthetic', value: 100 },
    ]);

    const result = await rebuildReferenceBand(store as any, 'basketball-free-throw', {
      tolerances: TOLERANCES,
    });

    expect(result.nClips).toBe(2);
    expect(store.upserts).toHaveLength(1);
    // mean 90, sample SD of [80,100] is 14.14, inside [10, 25], so it drives
    // the width - not the raw [80,100] extrema.
    expect(store.upserts[0].metrics.elbowAngle.range[0]).toBeCloseTo(75.86, 2);
    expect(store.upserts[0].metrics.elbowAngle.range[1]).toBeCloseTo(104.14, 2);
    expect(store.upserts[0].metrics.elbowAngle.mean).toBe(90);
  });

  it('excludes clips whose source does not match the filter', async () => {
    // The 8 clips seeded from scripts/downloads/ are source=null. ADR 0011
    // says they cannot define correct form, so a band asked for synthetic
    // clips must not silently absorb them.
    const store = fakeStore([
      { id: 'seeded', source: null, value: 10 },
      { id: 'gen-a', source: 'synthetic', value: 80 },
      { id: 'gen-b', source: 'synthetic', value: 100 },
    ]);

    const result = await rebuildReferenceBand(store as any, 'basketball-free-throw', {
      source: 'synthetic',
      tolerances: TOLERANCES,
    });

    expect(result.nClips).toBe(2);
    expect(result.sourceExtractionIds).toEqual(['extraction-gen-a', 'extraction-gen-b']);
    // 10 would have pulled the mean and widened the sample SD had it leaked
    // in - it does not, so the band is the same [80,100]-derived range as
    // the two-clip case above.
    expect(store.upserts[0].metrics.elbowAngle.range[0]).toBeCloseTo(75.86, 2);
    expect(store.upserts[0].metrics.elbowAngle.range[1]).toBeCloseTo(104.14, 2);
  });

  it('reports belowFloor rather than printing or throwing', async () => {
    const store = fakeStore([{ id: 'a', source: 'synthetic', value: 90 }]);

    const result = await rebuildReferenceBand(store as any, 'basketball-free-throw', {
      minClips: 5,
      tolerances: TOLERANCES,
    });

    expect(result.belowFloor).toBe(true);
    expect(result.nClips).toBe(1);
    // Still written: ADR 0011's goal is seeing the pipeline run end to end,
    // and a caller (CLI vs HTTP route) decides what to do about the warning.
    expect(store.upserts).toHaveLength(1);
  });

  it('does not flag belowFloor once the floor is met', async () => {
    const store = fakeStore(
      [1, 2, 3, 4, 5].map((n) => ({ id: `c${n}`, source: 'synthetic' as const, value: 80 + n })),
    );

    const result = await rebuildReferenceBand(store as any, 'basketball-free-throw', {
      minClips: 5,
      tolerances: TOLERANCES,
    });

    expect(result.belowFloor).toBe(false);
    expect(result.nClips).toBe(5);
  });

  it('throws with an actionable message when nothing matches', async () => {
    // buildToleranceProfile reads clipsMetrics[0] and would throw an
    // unhelpful TypeError on an empty array. Fail with the fix instead.
    const store = fakeStore([{ id: 'seeded', source: null, value: 10 }]);

    await expect(
      rebuildReferenceBand(store as any, 'basketball-free-throw', { source: 'synthetic', tolerances: TOLERANCES }),
    ).rejects.toThrow(/no pose extractions/i);
  });
});
