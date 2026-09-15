import { describe, expect, it } from 'vitest';
import {
  LEFT_WRIST, RIGHT_WRIST, type ContractMetrics, type FrameLandmarks, type LateralityConfig,
} from 'pipeline';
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

const LATERALITY: LateralityConfig = { model: 'dominant_limb', limbSet: 'arms', signal: 'excursion', landmark: 'wrist' };

/** Builds a minimal clip's worth of frames, fully visible on every landmark
 * (so both sides are "confidently tracked" per laterality.ts's own gate),
 * varying only the two wrists' world-x so `excursionSignal`'s margin is
 * controllable and easy to reason about (y/z fixed at 0, so excursion
 * reduces to each side's own x-range). */
function landmarksClip(rightWristXs: number[], leftWristXs: number[]): FrameLandmarks[] {
  return rightWristXs.map((rx, i) => {
    const image = Array.from({ length: 33 }, () => [0, 0, 0, 1] as [number, number, number, number]);
    const world = Array.from({ length: 33 }, () => [0, 0, 0] as [number, number, number]);
    world[RIGHT_WRIST] = [rx, 0, 0];
    world[LEFT_WRIST] = [leftWristXs[i], 0, 0];
    return { frameIdx: i, timestampMs: i * 33, detected: true, image, world };
  });
}

// Clearly right-dominant: right wrist ranges across 1 full unit, left barely
// moves - excursion margin is ~98%, comfortably confident.
const CONFIDENT_LANDMARKS = landmarksClip(
  [0, 0.25, 0.5, 0.75, 1, 0.9, 0.8],
  [0, 0.01, 0.02, 0.01, 0, 0.01, 0],
);

// Ambiguous: both wrists travel almost identically (0.7500 vs 0.7505) - a
// ~0.07% margin, below CONFIDENCE_MARGIN_RATIO's 1% floor. This is the
// back-view-clip shape #9 found: not noise, a genuinely close-to-symmetric
// motion where nothing should be trusted to pick a side.
const AMBIGUOUS_LANDMARKS = landmarksClip(
  [0, 0.25, 0.5, 0.75, 0.5],
  [0, 0.25, 0.5, 0.7505, 0.5],
);

interface FakeClip {
  id: string;
  source: string | null;
  value: number;
  /** No metrics stored - a clip re-analysis found nothing measurable on. */
  empty?: boolean;
  landmarks?: FrameLandmarks[];
  /** Stands in for the extraction's stored `canonical_yaw_degrees`. Defaults
   * to 0 (coronal) when OMITTED (undefined) - see `fakeStore` below. Pass
   * `null` explicitly to simulate the real DB's nullable column (no yaw ever
   * measured for that extraction). */
  yaw?: number | null;
}

/** Stands in for SupabaseStore. Not a mock of behaviour we then assert on -
 * the assertions are all about the band this produces, which is real
 * `buildToleranceProfile`/`resolveLaterality` output over real data.
 * `landmarks` defaults to `CONFIDENT_LANDMARKS` so existing tests, which
 * only care about `source` filtering, don't also have to reason about
 * laterality confidence. */
function fakeStore(clips: FakeClip[]) {
  const upserts: Array<{ skill: string; metrics: any; sourceExtractionIds: string[] }> = [];
  return {
    upserts,
    async getLatestPoseExtractionsForSkill() {
      return clips.map((c) => ({
        id: `extraction-${c.id}`,
        clip_id: c.id,
        features: c.empty ? {} : metricsAt(c.value),
        landmarks: c.landmarks ?? CONFIDENT_LANDMARKS,
        // undefined (omitted) -> defaults to 0 (coronal); explicit null
        // passes through as null, matching the real nullable DB column.
        canonical_yaw_degrees: c.yaw === undefined ? 0 : c.yaw,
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
      laterality: LATERALITY,
    });

    expect(result.nClips).toBe(2);
    expect(result.excludedForAmbiguousLaterality).toEqual([]);
    expect(store.upserts).toHaveLength(1);
    // mean 90, sample SD of [80,100] is 14.14, inside [10, 25], so it drives
    // the width - not the raw [80,100] extrema.
    expect(store.upserts[0].metrics.elbowAngle.range[0]).toBeCloseTo(75.86, 2);
    expect(store.upserts[0].metrics.elbowAngle.range[1]).toBeCloseTo(104.14, 2);
    expect(store.upserts[0].metrics.elbowAngle.mean).toBe(90);
  });

  it('excludes a clip with no measurable metrics from the band and its clip count', async () => {
    const store = fakeStore([
      { id: 'a', source: 'synthetic', value: 80 },
      { id: 'b', source: 'synthetic', value: 100 },
      { id: 'takeback-only', source: 'synthetic', value: 0, empty: true },
    ]);
    const result = await rebuildReferenceBand(store as any, 'basketball-free-throw', { tolerances: TOLERANCES, laterality: LATERALITY });
    expect(result.nClips).toBe(2);
    expect(result.labels).toEqual(['a', 'b']);
    expect(result.excludedForNoMetrics).toEqual(['takeback-only']);
    expect(store.upserts[0].sourceExtractionIds).toEqual(['extraction-a', 'extraction-b']);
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
      laterality: LATERALITY,
    });

    expect(result.nClips).toBe(2);
    expect(result.sourceExtractionIds).toEqual(['extraction-gen-a', 'extraction-gen-b']);
    // 10 would have pulled the mean and widened the sample SD had it leaked
    // in - it does not, so the band is the same [80,100]-derived range as
    // the two-clip case above.
    expect(store.upserts[0].metrics.elbowAngle.range[0]).toBeCloseTo(75.86, 2);
    expect(store.upserts[0].metrics.elbowAngle.range[1]).toBeCloseTo(104.14, 2);
  });

  it('excludes a source-matching clip whose laterality pick is ambiguous', async () => {
    // The gap this test guards: a clip can pass the `source` filter (it IS
    // synthetic, ADR 0011-legitimate provenance) and still not belong in the
    // band, because resolveLaterality couldn't confidently tell which arm is
    // dominant on it - see GitHub issue #9's abstention mechanism. Without
    // this check, an ambiguous clip's (possibly wrong-limb) metrics would
    // silently widen or corrupt the only band this skill has.
    const store = fakeStore([
      { id: 'good-a', source: 'synthetic', value: 80, landmarks: CONFIDENT_LANDMARKS },
      { id: 'good-b', source: 'synthetic', value: 100, landmarks: CONFIDENT_LANDMARKS },
      { id: 'ambiguous', source: 'synthetic', value: 10, landmarks: AMBIGUOUS_LANDMARKS },
    ]);

    const result = await rebuildReferenceBand(store as any, 'basketball-free-throw', {
      source: 'synthetic',
      tolerances: TOLERANCES,
      laterality: LATERALITY,
    });

    expect(result.nClips).toBe(2);
    expect(result.sourceExtractionIds).toEqual(['extraction-good-a', 'extraction-good-b']);
    expect(result.excludedForAmbiguousLaterality).toEqual(['ambiguous']);
    // The value 10 would have pulled the mean sharply and widened the SD had
    // it leaked in - confirms exclusion, not just that the count is right.
    expect(store.upserts[0].metrics.elbowAngle.mean).toBe(90);
  });

  it('throws with an actionable message when every source-matching clip is ambiguous', async () => {
    const store = fakeStore([
      { id: 'seeded', source: null, value: 10 },
      { id: 'ambiguous', source: 'synthetic', value: 50, landmarks: AMBIGUOUS_LANDMARKS },
    ]);

    await expect(
      rebuildReferenceBand(store as any, 'basketball-free-throw', { source: 'synthetic', tolerances: TOLERANCES, laterality: LATERALITY }),
    ).rejects.toThrow(/ambiguous laterality pick/i);
  });

  it('reports belowFloor rather than printing or throwing', async () => {
    const store = fakeStore([{ id: 'a', source: 'synthetic', value: 90 }]);

    const result = await rebuildReferenceBand(store as any, 'basketball-free-throw', {
      minClips: 5,
      tolerances: TOLERANCES,
      laterality: LATERALITY,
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
      laterality: LATERALITY,
    });

    expect(result.belowFloor).toBe(false);
    expect(result.nClips).toBe(5);
  });

  it('warns when contributing clips straddle camera classifications', async () => {
    // canonical_yaw_degrees near 0/180 is coronal, near 90/270 is sagittal -
    // see pipeline/src/cameraAngle.ts's classifyCameraView. A band pooled
    // across both is measuring camera artifact as if it were form variation.
    const store = fakeStore([
      { id: 'a', source: 'synthetic', value: 80, yaw: 2 },
      { id: 'b', source: 'synthetic', value: 100, yaw: 88 },
    ]);

    const result = await rebuildReferenceBand(store as any, 'basketball-free-throw', {
      source: 'synthetic', tolerances: TOLERANCES, laterality: LATERALITY,
    });

    expect(result.mixedViewWarning).toMatch(/coronal/);
    expect(result.mixedViewWarning).toMatch(/sagittal/);
    // Must name the actual contributing clips, not just the view labels - a
    // human needs something to go re-watch. Matches the "(label)" grouping
    // format, not just the bare letter, so this can't pass off an
    // incidental "a"/"b" elsewhere in the sentence (e.g. the article "a").
    expect(result.mixedViewWarning).toMatch(/\(a\)/);
    expect(result.mixedViewWarning).toMatch(/\(b\)/);
    // Must say it's advisory, not ground truth - canonical_yaw_degrees is a
    // whole-clip average that #40 documents as unreliable for a rotating
    // skill, so a reader must not act on this blindly.
    expect(result.mixedViewWarning).toMatch(/advisory/i);
    expect(result.bandId).toBeTruthy(); // still written - a warning, never a block
    expect(store.upserts).toHaveLength(1);
  });

  it('reports no warning when every clip agrees', async () => {
    const store = fakeStore([
      { id: 'a', source: 'synthetic', value: 80, yaw: 2 },
      { id: 'b', source: 'synthetic', value: 100, yaw: 4 },
    ]);

    const result = await rebuildReferenceBand(store as any, 'basketball-free-throw', {
      source: 'synthetic', tolerances: TOLERANCES, laterality: LATERALITY,
    });

    expect(result.mixedViewWarning).toBeNull();
  });

  it('does not warn when clips omit yaw entirely (fakeStore defaults to coronal)', async () => {
    // Regression guard for the fakeStore helper itself: existing tests in
    // this file construct FakeClips with no `yaw`, and those must keep
    // reading as agreeing (coronal) clips, not accidentally trip the new
    // mixed-view check.
    const store = fakeStore([
      { id: 'a', source: 'synthetic', value: 80 },
      { id: 'b', source: 'synthetic', value: 100 },
    ]);

    const result = await rebuildReferenceBand(store as any, 'basketball-free-throw', {
      source: 'synthetic', tolerances: TOLERANCES, laterality: LATERALITY,
    });

    expect(result.mixedViewWarning).toBeNull();
  });

  it('warns when every clip agrees WITH EACH OTHER but disagrees with the declared referenceView', async () => {
    // The #40 risk this guards: a skill (e.g. golf) whose clips are all
    // misclassified the SAME way by the whole-clip yaw average would
    // otherwise produce byView.size === 1 - "clips agree" - and ship a
    // wrong-plane band with no warning at all. Agreement among clips is not
    // the same thing as agreement with the truth.
    const store = fakeStore([
      { id: 'a', source: 'synthetic', value: 80, yaw: 2 },
      { id: 'b', source: 'synthetic', value: 100, yaw: 4 },
    ]);

    const result = await rebuildReferenceBand(store as any, 'basketball-free-throw', {
      source: 'synthetic', tolerances: TOLERANCES, laterality: LATERALITY, referenceView: 'sagittal',
    });

    expect(result.mixedViewWarning).toMatch(/coronal/);
    expect(result.mixedViewWarning).toMatch(/referenceView="sagittal"/);
    expect(result.mixedViewWarning).toMatch(/advisory/i);
    expect(result.bandId).toBeTruthy(); // still written - advisory, never a block
  });

  it('does not warn when the majority classification matches the declared referenceView', async () => {
    const store = fakeStore([
      { id: 'a', source: 'synthetic', value: 80, yaw: 2 },
      { id: 'b', source: 'synthetic', value: 100, yaw: 4 },
    ]);

    const result = await rebuildReferenceBand(store as any, 'basketball-free-throw', {
      source: 'synthetic', tolerances: TOLERANCES, laterality: LATERALITY, referenceView: 'coronal',
    });

    expect(result.mixedViewWarning).toBeNull();
  });

  it('treats a null canonical_yaw_degrees as its own unknown bucket, not a confident coronal', async () => {
    // classifyCameraView(0) reads coronal, so naively defaulting a null yaw
    // to 0 would silently manufacture a confident (and possibly wrong)
    // classification out of a measurement that was never taken. Two clips
    // agree (coronal); a third has no yaw at all - the missing one must not
    // count as a vote either way.
    const store = fakeStore([
      { id: 'a', source: 'synthetic', value: 80, yaw: 2 },
      { id: 'b', source: 'synthetic', value: 100, yaw: 4 },
      { id: 'c', source: 'synthetic', value: 90, yaw: null },
    ]);

    const result = await rebuildReferenceBand(store as any, 'basketball-free-throw', {
      source: 'synthetic', tolerances: TOLERANCES, laterality: LATERALITY, referenceView: 'coronal',
    });

    // Majority (a, b) agrees with the declaration, and the null clip is
    // excluded from that comparison rather than manufacturing a mismatch.
    expect(result.mixedViewWarning).toBeNull();
  });

  it('names the unknown bucket in the warning when one fires for another reason', async () => {
    const store = fakeStore([
      { id: 'a', source: 'synthetic', value: 80, yaw: 2 },
      { id: 'b', source: 'synthetic', value: 100, yaw: 4 },
      { id: 'c', source: 'synthetic', value: 90, yaw: null },
    ]);

    const result = await rebuildReferenceBand(store as any, 'basketball-free-throw', {
      source: 'synthetic', tolerances: TOLERANCES, laterality: LATERALITY, referenceView: 'sagittal',
    });

    expect(result.mixedViewWarning).toMatch(/unknown \(c\)/);
  });

  it('throws with an actionable message when nothing matches', async () => {
    // buildToleranceProfile reads clipsMetrics[0] and would throw an
    // unhelpful TypeError on an empty array. Fail with the fix instead.
    const store = fakeStore([{ id: 'seeded', source: null, value: 10 }]);

    await expect(
      rebuildReferenceBand(store as any, 'basketball-free-throw', { source: 'synthetic', tolerances: TOLERANCES, laterality: LATERALITY }),
    ).rejects.toThrow(/no pose extractions/i);
  });
});

// --allow-ambiguous-laterality is a deliberate, human-authorised compromise
// (issue #45: basketball's band sits below ADR 0011's floor of 5, and the MVP
// wants its third synthetic clip back). Two things must hold: it is OFF unless
// asked for, and a band built with it can always be traced afterwards - a
// compromise nobody can see is indistinguishable from a bug.
describe('allowAmbiguousLaterality', () => {
  const clips = [
    { id: 'confident-a', source: 'synthetic', value: 80 },
    { id: 'confident-b', source: 'synthetic', value: 100 },
    { id: 'ambiguous-c', source: 'synthetic', value: 120, landmarks: AMBIGUOUS_LANDMARKS },
  ];

  it('is off by default - the unconfident clip is still excluded', async () => {
    const store = fakeStore(clips);
    const result = await rebuildReferenceBand(store as any, 'basketball-free-throw', {
      tolerances: TOLERANCES, laterality: LATERALITY,
    });

    expect(result.nClips).toBe(2);
    expect(result.excludedForAmbiguousLaterality).toEqual(['ambiguous-c']);
    expect(result.admittedAmbiguousLaterality).toEqual([]);
    expect(result.labels).not.toContain('ambiguous-c');
  });

  it('admits the clip when explicitly asked, and the band actually changes', async () => {
    const store = fakeStore(clips);
    const result = await rebuildReferenceBand(store as any, 'basketball-free-throw', {
      tolerances: TOLERANCES, laterality: LATERALITY, allowAmbiguousLaterality: true,
    });

    expect(result.nClips).toBe(3);
    expect(result.labels).toContain('ambiguous-c');
    // Mean moves 90 -> 100 because the third clip's 120 is now in the pool.
    // Asserting the band, not just the bookkeeping: an "admitted" clip that
    // did not actually reach buildToleranceProfile would pass a label check.
    expect(store.upserts[0].metrics.elbowAngle.mean).toBeCloseTo(100, 6);
  });

  it('records an admitted clip as admitted, never as a normal contributor', async () => {
    const store = fakeStore(clips);
    const result = await rebuildReferenceBand(store as any, 'basketball-free-throw', {
      tolerances: TOLERANCES, laterality: LATERALITY, allowAmbiguousLaterality: true,
    });

    expect(result.admittedAmbiguousLaterality).toEqual(['ambiguous-c']);
    // A clip is excluded or admitted, never double-reported - otherwise a
    // caller summing the two lists double-counts it.
    expect(result.excludedForAmbiguousLaterality).not.toContain('ambiguous-c');
    expect(result.excludedForAmbiguousLaterality).toEqual([]);
  });

  it('leaves the field an empty array, not undefined, when the option is off', async () => {
    const store = fakeStore([{ id: 'a', source: 'synthetic', value: 80 }]);
    const result = await rebuildReferenceBand(store as any, 'basketball-free-throw', {
      tolerances: TOLERANCES, laterality: LATERALITY,
    });

    expect(result.admittedAmbiguousLaterality).toEqual([]);
  });
});
