# Tolerance Band Width Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the reference band's raw `[min, max]` with a declared-width formula so the band stops diverging as reference clips are added, and stops collapsing to zero width at one clip.

**Architecture:** `aggregateToleranceBand` becomes `mean ± clamp(K × sampleSD, tolerance, ceiling)`, with per-metric `tolerance`/`ceiling`/physical bounds declared as data in `content/skills.json` and passed into `pipeline` as a parameter (never read from disk — `pipeline/` stays pure). Bands gain an informational `confidence: 'ok' | 'low'` flag that is stored and displayed but never gates coaching.

**Tech Stack:** TypeScript, npm workspaces, vitest. Browser JS (no build step) in `devtools/review/public/`.

**Spec:** `docs/superpowers/specs/2026-08-03-tolerance-band-design.md`

## Global Constraints

- `pipeline/` stays pure: no filesystem, no network, no Node-only imports. Tolerances are a parameter, never a file read.
- `K = 1.0` (`SD_MULTIPLIER`), `MIN_CLIPS_FOR_CONFIDENCE = 3`.
- Sample standard deviation uses the `n − 1` denominator, short-circuiting to `0` when `n < 2` — never let `0/0` produce `NaN`.
- `confidence` is informational only. No changes to `coach/`, `api/`, or `app/` behaviour.
- Per-metric config values, copied verbatim into `content/skills.json`:

| metric | tolerance | ceiling | min | max |
|---|---|---|---|---|
| `elbowAngle` | 10 | 25 | 0 | 180 |
| `stanceWidthRatio` | 0.15 | 0.35 | 0 | — |
| `kneeBend` | 10 | 25 | 0 | 180 |
| `elbowFlare` | 5 | 12 | 0 | 180 |
| `releaseElbowExtension` | 8 | 20 | 0 | 180 |
| `followThroughHold` | 0.15 | 0.35 | 0 | — |

- Gates before any commit: `npm test --workspace pipeline` and `npm run check-state --workspace scripts`.

## File Structure

| File | Responsibility | Change |
|---|---|---|
| `pipeline/src/types.ts` | `MetricTolerance`, `MetricToleranceProfile`, `BandConfidence`; `ToleranceBand.confidence` | modify |
| `pipeline/src/diff.ts` | the band formula and its validation | modify |
| `pipeline/test/fixtures.ts` | `TEST_TOLERANCES`, updated `makeToleranceBand` | modify |
| `pipeline/test/diff.test.ts` | unit coverage of the formula | modify |
| `pipeline/test/bandConfidence.test.ts` | real-clip confidence assertions | create |
| `pipeline/test/analyzeAttempt.test.ts` | 7 `buildToleranceProfile` call sites | modify |
| `content/skills.json` | `metricTolerances` declaration | modify |
| `reference-bands/src/rebuildBand.ts` | pass tolerances through | modify |
| `reference-bands/test/rebuildBand.test.ts` | 5 call sites | modify |
| `scripts/extractReferencePoses.ts` | read + pass tolerances | modify |
| `scripts/ingestReferences.ts` | read + pass tolerances | modify |
| `devtools/review/stages.ts` | expose bands on the diff stage | modify |
| `devtools/review/public/app.js` | confidence column | modify |

---

### Task 1: Tolerance-aware band math, end to end

The signature change breaks every caller, so config, callers and tests all land together — this is the smallest unit that leaves the repo green.

**Files:**
- Modify: `pipeline/src/types.ts:62-67`
- Modify: `pipeline/src/diff.ts:1-29`
- Modify: `content/skills.json`
- Modify: `reference-bands/src/rebuildBand.ts:4-15,50-71`
- Modify: `scripts/extractReferencePoses.ts:39-42,130`
- Modify: `scripts/ingestReferences.ts:126-130,219`
- Test: `pipeline/test/fixtures.ts:31-33`, `pipeline/test/diff.test.ts:5-38`, `pipeline/test/analyzeAttempt.test.ts`, `reference-bands/test/rebuildBand.test.ts`

**Interfaces:**
- Consumes: nothing (first task).
- Produces: `MetricTolerance { tolerance: number; ceiling: number; min?: number; max?: number }`; `MetricToleranceProfile = Record<MetricName, MetricTolerance>`; `BandConfidence = 'ok' | 'low'`; `ToleranceBand` gains `confidence: BandConfidence`; `aggregateToleranceBand(phase: Phase, values: number[], tolerance: MetricTolerance): ToleranceBand`; `buildToleranceProfile(clipsMetrics: ContractMetrics[], tolerances: MetricToleranceProfile): ToleranceProfile`; `RebuildOptions` gains required `tolerances: MetricToleranceProfile`.

- [ ] **Step 1: Add the types**

In `pipeline/src/types.ts`, replace the `ToleranceBand` interface and add the new types above it:

```typescript
/** Per-metric band-width bounds, declared per skill in
 * content/skills.json's `metricTolerances` and passed in as a parameter -
 * pipeline/ never reads it from disk. `tolerance` is the MINIMUM band
 * half-width ("a difference smaller than this is not worth coaching"), which
 * is also what a single-clip band falls back to. `ceiling` is the maximum,
 * which bounds how far disagreeing clips can widen the band. `min`/`max` clamp
 * the resulting RANGE to physically possible values (a follow-through hold
 * cannot be negative), producing an asymmetric band near a boundary. */
export interface MetricTolerance {
  tolerance: number;
  ceiling: number;
  min?: number;
  max?: number;
}

export type MetricToleranceProfile = Record<MetricName, MetricTolerance>;

/** 'low' means the band is not to be trusted - either the reference clips
 * disagree past `ceiling`, or there are too few of them to estimate a spread.
 * Informational only: it is stored and displayed, and deliberately does NOT
 * gate coaching (MVP decision, see the design doc). */
export type BandConfidence = 'ok' | 'low';

export interface ToleranceBand {
  phase: Phase;
  mean: number;
  range: [number, number];
  nClips: number;
  confidence: BandConfidence;
}
```

- [ ] **Step 2: Update the test fixtures**

In `pipeline/test/fixtures.ts`, replace `makeToleranceBand` and add `TEST_TOLERANCES`. Import `MetricToleranceProfile` and `BandConfidence` alongside the existing type imports.

```typescript
export function makeToleranceBand(
  phase: Phase,
  mean: number,
  range: [number, number],
  nClips = 2,
  confidence: BandConfidence = 'ok',
): ToleranceBand {
  return { phase, mean, range, nClips, confidence };
}

/** Mirrors content/skills.json's `metricTolerances` exactly. Duplicated
 * rather than read from disk so pipeline's tests stay filesystem-free. */
export const TEST_TOLERANCES: MetricToleranceProfile = {
  elbowAngle: { tolerance: 10, ceiling: 25, min: 0, max: 180 },
  stanceWidthRatio: { tolerance: 0.15, ceiling: 0.35, min: 0 },
  kneeBend: { tolerance: 10, ceiling: 25, min: 0, max: 180 },
  elbowFlare: { tolerance: 5, ceiling: 12, min: 0, max: 180 },
  releaseElbowExtension: { tolerance: 8, ceiling: 20, min: 0, max: 180 },
  followThroughHold: { tolerance: 0.15, ceiling: 0.35, min: 0 },
};
```

- [ ] **Step 3: Write the failing tests**

Replace the `aggregateToleranceBand` and `buildToleranceProfile` describe blocks in `pipeline/test/diff.test.ts` (lines 5-38) with the following. Add `TEST_TOLERANCES` to the existing import from `./fixtures`.

```typescript
const ELBOW = TEST_TOLERANCES.elbowAngle;          // tolerance 10, ceiling 25
const HOLD = TEST_TOLERANCES.followThroughHold;    // tolerance 0.15, ceiling 0.35, min 0

describe('aggregateToleranceBand', () => {
  it('uses K * sample SD as the half-width when it sits between the floor and the ceiling', () => {
    // [90,100,110] -> mean 100, sample SD 10, K=1 -> half-width 10.
    const band = aggregateToleranceBand('setup', [90, 100, 110], ELBOW);
    expect(band.mean).toBeCloseTo(100, 5);
    expect(band.range[0]).toBeCloseTo(90, 5);
    expect(band.range[1]).toBeCloseTo(110, 5);
    expect(band.nClips).toBe(3);
    expect(band.confidence).toBe('ok');
  });

  it('floors a single-clip band at `tolerance` instead of collapsing to zero width', () => {
    const band = aggregateToleranceBand('setup', [97], ELBOW);
    expect(band.range[0]).toBeCloseTo(87, 5);
    expect(band.range[1]).toBeCloseTo(107, 5);
  });

  it('never emits NaN at n=1, where the n-1 denominator would be 0/0', () => {
    const band = aggregateToleranceBand('setup', [97], ELBOW);
    expect(Number.isFinite(band.range[0])).toBe(true);
    expect(Number.isFinite(band.range[1])).toBe(true);
    expect(Number.isFinite(band.mean)).toBe(true);
  });

  it('marks a single-clip band low confidence - zero spread is no information, not agreement', () => {
    expect(aggregateToleranceBand('setup', [97], ELBOW).confidence).toBe('low');
  });

  it('marks a two-clip band low confidence even when the two clips agree exactly', () => {
    expect(aggregateToleranceBand('setup', [100, 100], ELBOW).confidence).toBe('low');
  });

  it('caps the half-width at `ceiling` and marks it low when clips disagree past it', () => {
    // [50,100,150] -> mean 100, sample SD 50 -> would be 50, capped to 25.
    const band = aggregateToleranceBand('setup', [50, 100, 150], ELBOW);
    expect(band.range[0]).toBeCloseTo(75, 5);
    expect(band.range[1]).toBeCloseTo(125, 5);
    expect(band.nClips).toBe(3);
    expect(band.confidence).toBe('low');
  });

  it('clamps the range to physical bounds, producing an asymmetric band at a boundary', () => {
    // mean 0.05 +/- 0.15 = [-0.10, 0.20]; a negative hold duration is meaningless.
    const band = aggregateToleranceBand('followThrough', [0.05, 0.05, 0.05], HOLD);
    expect(band.range[0]).toBe(0);
    expect(band.range[1]).toBeCloseTo(0.2, 5);
  });

  it('throws rather than silently producing NaN on empty input', () => {
    expect(() => aggregateToleranceBand('setup', [], ELBOW)).toThrow();
  });

  it('throws on an inverted config, which would make clamp return the wrong bound', () => {
    expect(() => aggregateToleranceBand('setup', [100], { tolerance: 30, ceiling: 25 }))
      .toThrow(/tolerance/);
  });
});

describe('buildToleranceProfile', () => {
  it('aggregates every contract metric across all supplied clips', () => {
    const clips = [
      makeContractMetrics({ elbowAngle: 90, kneeBend: 140 }),
      makeContractMetrics({ elbowAngle: 110, kneeBend: 160 }),
    ];
    const profile = buildToleranceProfile(clips, TEST_TOLERANCES);
    expect(profile.elbowAngle.mean).toBeCloseTo(100, 5);
    // sample SD of [90,110] is 14.14, inside [10, 25], so it drives the width.
    expect(profile.elbowAngle.range[0]).toBeCloseTo(85.86, 2);
    expect(profile.elbowAngle.range[1]).toBeCloseTo(114.14, 2);
    expect(profile.elbowAngle.phase).toBe('setup');
    expect(profile.kneeBend.phase).toBe('dip');
    // Two clips is below the confidence floor regardless of agreement.
    expect(profile.elbowAngle.confidence).toBe('low');
  });
});
```

- [ ] **Step 4: Run the tests to verify they fail**

Run: `npm test --workspace pipeline -- diff.test.ts`
Expected: FAIL — `aggregateToleranceBand` takes 2 arguments, and `TEST_TOLERANCES` is not exported yet.

- [ ] **Step 5: Implement the formula**

Replace lines 1-29 of `pipeline/src/diff.ts` (the imports, `aggregateToleranceBand`, and `buildToleranceProfile`) with:

```typescript
import type {
  ContractMetrics, MetricName, MetricTolerance, MetricToleranceProfile,
  ToleranceBand, ToleranceProfile, DiffResult, Phase, BandConfidence,
} from './types';

/** How many standard deviations of reference-clip disagreement the band
 * spans. 1.0 covers ~68% of a normal population - chosen because at n=3 the
 * old raw min/max landed near +/-1 SD, so this keeps existing bands roughly
 * where they were rather than silently widening every one. Conventional, not
 * derived: fitting it needs coach-labelled clips (see the design doc's
 * calibration experiment). */
const SD_MULTIPLIER = 1.0;

/** Below this, spread carries no information: one clip has none at all, and
 * two give a single degree of freedom. Distinct from `RebuildResult.belowFloor`
 * (default 5), which describes a whole REBUILD rather than one band. */
const MIN_CLIPS_FOR_CONFIDENCE = 3;

/** Sample standard deviation (n-1 denominator). Short-circuits below two
 * values because n-1 would be 0 there: the division is 0/0, which is NaN, not
 * 0 - and a NaN would sail through `clamp` and poison the band silently. */
function sampleStandardDeviation(values: number[], mean: number): number {
  if (values.length < 2) return 0;
  const sumSquares = values.reduce((acc, v) => acc + (v - mean) ** 2, 0);
  return Math.sqrt(sumSquares / (values.length - 1));
}

/** Aggregates a metric's values across every reference clip into a band:
 * `mean +/- clamp(K * sampleSD, tolerance, ceiling)`, then clamped to the
 * metric's physically possible range.
 *
 * Replaces a raw [min, max] range. Min/max is an extremum statistic -
 * monotonically non-decreasing in sample size - so it collapsed to zero width
 * at one clip (flagging everything) and widened without limit as clips were
 * added (flagging nothing). There was no n at which it was calibrated. See
 * docs/PIPELINE.md section 7. */
export function aggregateToleranceBand(
  phase: Phase,
  values: number[],
  tolerance: MetricTolerance,
): ToleranceBand {
  if (values.length === 0) throw new Error('aggregateToleranceBand: no values to aggregate');
  if (tolerance.tolerance > tolerance.ceiling) {
    throw new Error(
      `aggregateToleranceBand: tolerance (${tolerance.tolerance}) exceeds ceiling ` +
        `(${tolerance.ceiling}) - clamp would return the wrong bound. Fix content/skills.json.`,
    );
  }

  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const scaledSpread = SD_MULTIPLIER * sampleStandardDeviation(values, mean);
  const halfWidth = Math.min(Math.max(scaledSpread, tolerance.tolerance), tolerance.ceiling);

  let low = mean - halfWidth;
  let high = mean + halfWidth;
  if (tolerance.min !== undefined) low = Math.max(low, tolerance.min);
  if (tolerance.max !== undefined) high = Math.min(high, tolerance.max);

  const confidence: BandConfidence =
    scaledSpread > tolerance.ceiling || values.length < MIN_CLIPS_FOR_CONFIDENCE ? 'low' : 'ok';

  return { phase, mean, range: [low, high], nClips: values.length, confidence };
}

/** Builds a full tolerance profile (one band per contract metric) from every
 * reference clip's ContractMetrics for a skill - see `reference_bands` in
 * docs/ARCHITECTURE.md: one row per skill, not one per camera angle. */
export function buildToleranceProfile(
  clipsMetrics: ContractMetrics[],
  tolerances: MetricToleranceProfile,
): ToleranceProfile {
  const names = Object.keys(clipsMetrics[0]) as MetricName[];
  const profile = {} as ToleranceProfile;
  for (const name of names) {
    const phase = clipsMetrics[0][name].phase;
    const values = clipsMetrics.map((m) => m[name].value);
    profile[name] = aggregateToleranceBand(phase, values, tolerances[name]);
  }
  return profile;
}
```

- [ ] **Step 6: Run the tests to verify they pass**

Run: `npm test --workspace pipeline -- diff.test.ts`
Expected: PASS (all 11 tests in the two describe blocks).

- [ ] **Step 7: Declare the tolerances in `content/skills.json`**

Add this key to the single skill object, after `"laterality"`:

```json
  "metricTolerances": {
    "elbowAngle": { "tolerance": 10, "ceiling": 25, "min": 0, "max": 180 },
    "stanceWidthRatio": { "tolerance": 0.15, "ceiling": 0.35, "min": 0 },
    "kneeBend": { "tolerance": 10, "ceiling": 25, "min": 0, "max": 180 },
    "elbowFlare": { "tolerance": 5, "ceiling": 12, "min": 0, "max": 180 },
    "releaseElbowExtension": { "tolerance": 8, "ceiling": 20, "min": 0, "max": 180 },
    "followThroughHold": { "tolerance": 0.15, "ceiling": 0.35, "min": 0 }
  },
```

- [ ] **Step 8: Thread tolerances through `reference-bands`**

In `reference-bands/src/rebuildBand.ts`: import `MetricToleranceProfile` from `pipeline` alongside `ContractMetrics`. Add this field to `RebuildOptions`:

```typescript
  /** Per-metric band-width bounds, from content/skills.json's
   * `metricTolerances`. Required: this package composes pipeline, and
   * pipeline never reads config from disk. */
  tolerances: MetricToleranceProfile;
```

Then change the parameter from `options: RebuildOptions = {}` to `options: RebuildOptions` (the default must go — `tolerances` has no sensible fallback), and line 71 to:

```typescript
  const profile = buildToleranceProfile(
    contributing.map((e) => e.features as ContractMetrics),
    options.tolerances,
  );
```

- [ ] **Step 9: Update the two production scripts**

In `scripts/extractReferencePoses.ts`, widen the `skillEntry` type at line 39-42 to include `metricTolerances: MetricToleranceProfile` (import the type from `pipeline`), then change line 130 to:

```typescript
  const profile = buildToleranceProfile(allMetrics, skillEntry.metricTolerances);
```

In `scripts/ingestReferences.ts`, after the `laterality` line at 130 add:

```typescript
  const tolerances: MetricToleranceProfile = skill.metricTolerances;
  if (!tolerances) throw new Error(`skills.json entry "${SKILL_ID}" has no metricTolerances block`);
```

and change line 219 to:

```typescript
  const result = await rebuildReferenceBand(store, SKILL_ID, { source: 'synthetic', minClips: MIN_CLIPS, tolerances });
```

Import `MetricToleranceProfile` from `pipeline` in both files.

- [ ] **Step 10: Update the remaining test call sites**

In `pipeline/test/analyzeAttempt.test.ts`, add `TEST_TOLERANCES` to the `./fixtures` import and pass it as the second argument to all 7 `buildToleranceProfile(...)` calls (lines 28, 39, 54, 62, 70, 82, 97).

**Two of those tests need more than a second argument** — their premises depended on the old statistic.

First, the test at line 38 (`'a clip that contributed to a multi-clip band always falls in-band against that band, by construction'`). That was true only while the band was raw `[min, max]`. With a capped half-width a contributing outlier can now sit *outside* the band it helped build — which is the entire point of the ceiling. Verified: pooling `right` + `back` puts `right`'s `elbowFlare` 24.86 from the mean against a ceiling of 12. Replace the whole test with:

```typescript
  it('a contributing clip falls in-band except where the ceiling capped that metric', () => {
    // Was "always in-band, by construction" - true only while the band was a
    // raw [min,max] range. A capped half-width means a contributing outlier
    // can now sit outside the band it helped build, which is what the cap is
    // FOR. elbowFlare is exactly that case: right=59.3 vs back=9.6 (a
    // cross-view pool - see #40) leaves the clip 24.9 from the mean against a
    // ceiling of 12.
    const profile = buildToleranceProfile(
      [referenceMetrics(rightFrames), referenceMetrics(backFrames)],
      TEST_TOLERANCES,
    );
    const result = analyzeAttempt(rightFrames, profile, BASKETBALL_LATERALITY_CONFIG);
    expect(result.valid).toBe(true);
    if (!result.valid) return;
    for (const [name, d] of Object.entries(result.diffs)) {
      expect(d.inBand, name).toBe(name !== 'elbowFlare');
    }
  });
```

Second, the test at line 22 still passes (a zero delta sits inside any band), but its comment now lies. Replace the phrase `"A single-clip reference band is a documented degenerate case (zero-width range = the clip's own value)"` with `"A single-clip reference band is centred on the clip's own value with the declared tolerance as its half-width"`. The rest of that comment stands.

In `reference-bands/test/rebuildBand.test.ts`, add this constant near the top:

```typescript
const TOLERANCES = {
  elbowAngle: { tolerance: 10, ceiling: 25, min: 0, max: 180 },
  stanceWidthRatio: { tolerance: 0.15, ceiling: 0.35, min: 0 },
  kneeBend: { tolerance: 10, ceiling: 25, min: 0, max: 180 },
  elbowFlare: { tolerance: 5, ceiling: 12, min: 0, max: 180 },
  releaseElbowExtension: { tolerance: 8, ceiling: 20, min: 0, max: 180 },
  followThroughHold: { tolerance: 0.15, ceiling: 0.35, min: 0 },
} as const;
```

Then add `tolerances: TOLERANCES` to the options object at each of the 5 call sites (lines 53, 71, 84, 100, 114). Line 53 currently passes no options at all — give it `{ tolerances: TOLERANCES }`.

- [ ] **Step 11: Run every affected suite**

Run each and confirm PASS:

```bash
npm test --workspace pipeline
npm test --workspace reference-bands
npm run typecheck --workspace scripts
npm run check-state --workspace scripts
```

Expected: `pipeline` 121+ passing, `reference-bands` passing, typecheck clean, `checkState: ok`.

- [ ] **Step 12: Commit**

```bash
git add pipeline/src/types.ts pipeline/src/diff.ts pipeline/test/fixtures.ts \
  pipeline/test/diff.test.ts pipeline/test/analyzeAttempt.test.ts \
  content/skills.json reference-bands/src/rebuildBand.ts \
  reference-bands/test/rebuildBand.test.ts \
  scripts/extractReferencePoses.ts scripts/ingestReferences.ts
git commit -m "feat: tolerance bands from declared width, not clip extrema"
```

---

### Task 2: Real-clip confidence assertions

Synthetic tests cannot catch a change that is only wrong on real, noisy data — see `docs/ARCHITECTURE.md` § Testing.

**Files:**
- Create: `pipeline/test/bandConfidence.test.ts`

**Interfaces:**
- Consumes: `buildToleranceProfile(clipsMetrics, tolerances)` and `TEST_TOLERANCES` from Task 1.
- Produces: nothing.

- [ ] **Step 1: Write the failing test**

Create `pipeline/test/bandConfidence.test.ts`. The import style matches `analyzeAttempt.test.ts` exactly — direct JSON imports plus `BASKETBALL_LATERALITY_CONFIG`; there is no `loadFixture` helper in this repo.

```typescript
import { describe, expect, it } from 'vitest';
import { buildToleranceProfile } from '../src/diff';
import { analyzeReferenceClip } from '../src/analyzeReferenceClip';
import { BASKETBALL_LATERALITY_CONFIG, TEST_TOLERANCES } from './fixtures';
import type { FrameLandmarks } from '../src/types';
import realRight from './fixtures/real-clip-free-throw-right.json';
import realRight2 from './fixtures/real-clip-free-throw-right2.json';
import realWomanRight from './fixtures/real-clip-free-throw-woman-right.json';

/** The three SIDE-VIEW fixtures only. The back-view clip is deliberately
 * excluded: pooling camera angles is its own bug (issue #40) and would
 * contaminate what this test is measuring. */
const sideViewFrames = [realRight, realRight2, realWomanRight] as unknown as FrameLandmarks[][];

describe('band confidence on real clips', () => {
  const metrics = sideViewFrames.map(
    (frames) => analyzeReferenceClip(frames, BASKETBALL_LATERALITY_CONFIG).metrics,
  );
  const profile = buildToleranceProfile(metrics, TEST_TOLERANCES);

  it('rates elbowFlare confident - the three clips agree to within ~3 degrees', () => {
    expect(profile.elbowFlare.confidence).toBe('ok');
  });

  it('rates elbowAngle low confidence - the clips disagree past its ceiling', () => {
    // TRIPWIRE: this assertion INVERTS when issue #41 is fixed. right2's
    // phase detection returns setup === dip and reads the setup elbow at
    // 158.6 degrees instead of ~85, which alone drives the SD to 33 against a
    // ceiling of 25. When #41 lands the SD drops to ~10 and this becomes
    // 'ok' - change the expectation then, do not delete the test.
    expect(profile.elbowAngle.confidence).toBe('low');
  });
});
```

- [ ] **Step 2: Run it to verify it passes**

Run: `npm test --workspace pipeline -- bandConfidence.test.ts`
Expected: PASS, 2 tests. (This test describes behaviour Task 1 already built, so it passes immediately — it is a characterisation test locking in real-clip behaviour, not a red-green cycle. If it fails, Task 1 is wrong; do not adjust the expectations to match.)

- [ ] **Step 3: Commit**

```bash
git add pipeline/test/bandConfidence.test.ts
git commit -m "test: real-clip band confidence, with a tripwire on #41"
```

---

### Task 3: Surface confidence in devtools/review

**Files:**
- Modify: `devtools/review/stages.ts:204-215`
- Modify: `devtools/review/public/app.js` (`diffTable`)

**Interfaces:**
- Consumes: `ToleranceBand.confidence` from Task 1.
- Produces: the `diff` stage's `data` gains `bands: ToleranceProfile`.

`MetricDiff` is deliberately NOT changed — the devtool already holds the whole band at `opts.referenceBand.metrics`, so passing it through costs nothing and keeps confidence out of the type that `coach/` and `app/` consume.

- [ ] **Step 1: Pass the bands through the diff stage**

In `devtools/review/stages.ts`, change the `push({ ... })` at line 209-215 so its `data` carries both:

```typescript
      data: { diffs, bands: opts.referenceBand.metrics },
```

- [ ] **Step 2: Render a confidence column**

In `devtools/review/public/app.js`, change `diffTable(diffs)` to `diffTable(diffs, bands)`, add a `conf` header cell, and add the cell per row. The header string becomes:

```javascript
  table.innerHTML = '<thead><tr><th>metric</th><th>phase</th><th class="num">user</th><th class="num">ref mean</th><th class="num">ref range</th><th class="num">Δ</th><th>conf</th></tr></thead>';
```

and inside the row loop, before `tr.innerHTML = ...`:

```javascript
    // 'low' means the reference clips disagree past this metric's ceiling, or
    // there are too few of them. Informational: the metric is still coached.
    const confidence = bands?.[name]?.confidence ?? '—';
```

then append this cell to the end of the `tr.innerHTML` template, immediately before the closing backtick:

```javascript
      <td class="${confidence === 'low' ? 'out-of-band' : 'in-band'}">${confidence}</td>
```

Finally update the caller in `stageDetail`'s `case 'diff':` to `return diffTable(stage.data.diffs, stage.data.bands);`

- [ ] **Step 3: Verify it parses and typechecks**

```bash
node --check devtools/review/public/app.js
npm run typecheck --workspace devtools/review
```

Expected: both clean. `node --check` matters here — `devtools/review/public/` has no build step and no test suite, so a syntax error would otherwise only surface in the browser.

- [ ] **Step 4: Verify in the browser**

```bash
npm run start --workspace devtools-review
```

Open `http://localhost:4500`, pick a reference clip, expand the "Diff vs. reference band" card. Expected: a `conf` column showing `ok` or `low` per metric. Stop the server when done.

- [ ] **Step 5: Commit**

```bash
git add devtools/review/stages.ts devtools/review/public/app.js
git commit -m "feat(devtools): show per-metric band confidence in the diff card"
```

---

### Task 4: Documentation

**Files:**
- Modify: `docs/PIPELINE.md:551-567` (section 7)
- Modify: `README.md`
- Modify: `STATE.md`
- Modify: `SESSION-NOTES.md`

**Interfaces:**
- Consumes: everything above.
- Produces: nothing.

- [ ] **Step 1: Rewrite PIPELINE.md section 7**

Replace the first two bullets of "## 7. Multi-clip reference aggregation (tolerance bands)" — the `[min, max]` one and the "Degenerate single-clip case" one. Both are now wrong: there is no zero-width band any more. Use:

```markdown
- **One tolerance band per skill**, aggregated across every reference clip for
  that skill regardless of camera angle (`buildToleranceProfile` in
  `pipeline/src/diff.ts`). Each metric's band is
  `mean ± clamp(K × sampleSD, tolerance, ceiling)`, then clamped to the
  metric's physically possible range. `K = 1.0`. The aggregation math stays
  skill-agnostic: it operates on named metric values and never needs to know
  what they measure.
- **`tolerance` and `ceiling` are declared per skill**, in
  `content/skills.json`'s `metricTolerances`, and passed into `pipeline` as a
  parameter — `pipeline/` never reads config from disk. `tolerance` is the
  minimum half-width ("a difference smaller than this is not worth
  coaching"), which is also what a one-clip band falls back to instead of
  collapsing to zero. `ceiling` is the maximum, which stops disagreeing clips
  widening the band without limit. Physical bounds (`min`/`max`) clamp the
  resulting range, so a band can be asymmetric near a boundary — a
  follow-through hold cannot be negative.
- **`confidence` is informational.** A band reads `'low'` when the clips
  disagree past `ceiling`, or when there are fewer than 3 of them. It is
  stored and displayed in `devtools/review`, and deliberately does NOT gate
  coaching. A capped band also means a contributing clip can fall outside the
  band it helped build — that is the cap working, not a bug.

Why not raw `[min, max]`, and how to tune the declared widths as the reference
set grows: `docs/superpowers/specs/2026-08-03-tolerance-band-design.md`.
```

- [ ] **Step 2: Update the README**

Add the `metricTolerances` block to whatever section of `README.md` describes `content/skills.json`. If no such section exists, add one sentence to the skill-configuration description noting that band widths are declared there per metric.

- [ ] **Step 3: Rewrite STATE.md**

Move the band work out of the `#39` bullet under "Blocked / needs a human" — that entry is about attempts being self-graded, which this does not fix. Add a line under "In flight" recording that band width is now declared rather than derived from clip extrema, and that 4 of 6 metrics currently read `low` confidence pending #41 and #18. **Keep the file at 60 non-blank lines or fewer** — `npm run check-state --workspace scripts` enforces it, so compress an existing line if needed.

- [ ] **Step 4: Prepend a SESSION-NOTES.md entry**

One entry, newest first, directly below the `<!-- PREPEND NEW ENTRIES DIRECTLY BELOW THIS LINE -->` marker. Fill in "What this means for you" honestly — the important part for the other human is that `buildToleranceProfile` and `rebuildReferenceBand` both changed signature, so any in-flight branch calling them will not compile.

- [ ] **Step 5: Run the gates**

```bash
npm test --workspace pipeline
npm run check-state --workspace scripts
```

Expected: tests pass, `checkState: ok`.

- [ ] **Step 6: Commit**

```bash
git add docs/PIPELINE.md README.md STATE.md SESSION-NOTES.md
git commit -m "docs: record the tolerance-band width change"
```

---

---

## Operational follow-up (needs `scripts/.env`, not part of any task)

`reference_bands.metrics` is stored JSON, so nothing needs a migration — but every band row already in the database was written by the old min/max code and has no `confidence` field. Re-derive them:

```bash
npm run ingest-references --workspace scripts basketball-free-throw
```

`rebuildReferenceBand` is a pure re-derivation from the stored `pose_extractions` (`rebuildBand.ts:33`), so this is safe to re-run and needs no cleanup first. Until it runs, the live band keeps its old shape while the code expects the new one — check `devtools/review`'s diff card shows a `conf` column with real values rather than `—` afterwards.

## Deliberately out of scope

- **#41** (phase detection returning `setup === dip`) — the dominant cause of the current `elbowAngle` width, fixed separately. Task 2's tripwire watches for it.
- **#40** (camera-angle gating) — separate issue.
- Gating coaching on `confidence` — MVP decision, revisit post-MVP.
- Replacing `K × SD` with a robust estimator — needs n ≥ 15-20.
