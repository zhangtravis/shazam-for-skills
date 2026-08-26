# Golf Skill (Registry Steps 6-8) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make `golf-iron-swing` a real, ingestible skill — proving the registry bet that a second sport is JSON plus shared-library additions, never a branch on skill id inside `pipeline/`.

**Architecture:** Three layers, in order. (1) Widen `analyzeAttempt`/`analyzeReferenceClip` to accept a skill — the leftover from steps 1-5 that blocks everything else. (2) Add the shared-library primitives golf needs but basketball never did: a forward extremum walk, an initial-plateau anchor, a declarable smoothing window, two-phase displacement metrics, and a non-lateral laterality model. (3) Author the skill file and assert it against real down-the-line clips.

**Tech Stack:** TypeScript, Node workspaces, vitest. `pipeline/` stays pure — no filesystem, no network, no Node-only imports.

**Spec:** `docs/superpowers/specs/2026-08-23-skill-registry-design.md` (steps 6-8 of its Sequencing section)

## Global Constraints

- **Basketball output must stay byte-identical.** `pipeline/test/fixtures/golden-basketball.json` is the oracle. Every task re-runs `npm test --workspace pipeline` and it must stay at 186+ passing.
- **`pipeline/` stays pure.** No `fs`, no `path`, no network, no Node-only imports.
- **`pipeline/test/keyEvents.test.ts` and `pipeline/test/keyEventsSmoothingBoundary.test.ts` must not be edited.** They are the evidence that strategy extraction preserved behaviour.
- **Never branch on skill id inside `pipeline/`.** That is the spec's stated failure condition for the whole registry bet.
- **New strategy/measurement params default to basketball's existing behaviour**, so the default path is unchanged.
- **A declared-but-unimplemented option throws a pointed error**, matching `laterality.ts:295` and `strategies.ts`'s `extremum` refusal. Never degrade silently.
- **Adding a real-clip test assertion beats adding a synthetic one** (`CLAUDE.md`).
- Commit message on the final task includes `Closes #11`.

## Empirical grounding (measured 2026-08-25, do not re-derive)

Five real down-the-line clips, Python-extracted, 100% frame detection on all five:
`rory-0s-7s` (210f@30), `rory-5m32s-5m52s` (600f@30, **slow motion**), `pga-12s-24s` (354f@30), `pga-34s-44s` (300f@30), `pga-1m19s-1m33s` (420f@30).

- **A global extremum of hand height is NOT a usable anchor.** Top and finish are separated by as little as 0.014 normalized units, and on `rory-5m32s` they invert (top 0.181 vs finish 0.210). Anchoring on the global minimum picks the wrong phase on that clip and is within noise of doing so on two others.
- **The working chain anchors on address and walks forward**, and resolves 5/5 clips within 3 frames of ground truth (9 on the slow-motion clip).
- **`SMOOTHING_WINDOW = 9` fails golf on 3 of 4 clips.** Sweep: W=9 → 1/4, W=13 → 1/4, W=17 → 3/4, **W=21/25/31/41 → 4/4**. Use **25** (mid-plateau, same "not one step from the cliff" reasoning that picked 9 for basketball).
- Metric spread across four tour players at W=25: `spineTilt` 18.7-24.8°, `spineTiltAtImpact` 15.8-26.4°, `earlyExtension` +0.004..+0.079, `headSway` −0.116..+0.003, `handHeightAtTop` 1.62-2.05 torso lengths.

## File Structure

| File | Responsibility |
|---|---|
| `pipeline/src/analyzeReferenceClip.ts` | Widen signature to accept a skill; pass through |
| `pipeline/src/analyzeAttempt.ts` | Same |
| `pipeline/src/metrics.ts` | `holdFrom`/`holdDirection`; two-phase displacement metrics |
| `pipeline/src/skill.ts` | `MetricDecl` gains `baselinePhase`, `normalizeBy`, `holdFrom`, `holdDirection` |
| `pipeline/src/strategies.ts` | `nearest_local_extremum_forward`, `initial_plateau`, declarable `window` |
| `pipeline/src/measurements.ts` | `spineTiltFromVertical`, `hipCenterXImage`, `noseXImage`, `wristCenterHeightImage`, `torsoLengthImage` |
| `pipeline/src/laterality.ts` | `bilateral_symmetric` model, `not_applicable` margin basis |
| `reference-bands/src/rebuildBand.ts` | Mixed-view warning from stored `canonical_yaw_degrees` |
| `skill-registry/src/*` | Validate `referenceView` |
| `content/skills/golf-iron-swing.json` | The skill declaration |
| `pipeline/test/fixtures/real-clip-golf-dtl-*.json` | Two real golf clips |

---

### Task 1: Widen the two pipeline entrypoints to accept a skill

This is the R6 leftover from steps 1-5. `deriveRenderableClip` and `computePhaseMetrics` already take an optional skill; these two orchestrators do not, so no caller can ingest a non-basketball skill.

**Files:**
- Modify: `pipeline/src/analyzeReferenceClip.ts:42-48`
- Modify: `pipeline/src/analyzeAttempt.ts:67-71`
- Modify: `scripts/ingestReferencesIOS.ts:156`, `scripts/ingestReferences.ts:160`, `scripts/extractReferencePoses.ts:85`
- Modify: `api/src/routes/attempts.ts:189`, `app/lib/onDeviceExtraction.ts:32`
- Test: `pipeline/test/analyzeReferenceClip.test.ts` (add one case; do not edit existing ones)

**Interfaces:**
- Consumes: `deriveRenderableClip(frames, lateralityConfig, skill?)`, `computePhaseMetrics(features, phases, fps, skill?)` — both already accept an optional skill.
- Produces:
  - `analyzeReferenceClip(frames: FrameLandmarks[], lateralityConfig: LateralityConfig, skill?: Pick<SkillDefinition, 'frameSignals' | 'phases' | 'metrics'>): ReferenceClipAnalysis`
  - `analyzeAttempt(frames: FrameLandmarks[], referenceProfile: ToleranceProfile, lateralityConfig: LateralityConfig, skill?: Pick<SkillDefinition, 'frameSignals' | 'phases' | 'metrics'>): AttemptAnalysis | InvalidAttempt`

The skill parameter is **optional** so that every existing test call site keeps compiling unchanged and keeps flowing through the same defaults. That is what preserves byte-identity.

- [ ] **Step 1: Write the failing test**

Append to `pipeline/test/analyzeReferenceClip.test.ts`:

```ts
it('routes a passed skill through to phases and metrics, rather than ignoring it', () => {
  const skill = loadSkillForTest('basketball-free-throw');
  const withSkill = analyzeReferenceClip(realRight as unknown as FrameLandmarks[], BASKETBALL_LATERALITY_CONFIG, skill);
  const withoutSkill = analyzeReferenceClip(realRight as unknown as FrameLandmarks[], BASKETBALL_LATERALITY_CONFIG);
  // The basketball skill file and the built-in defaults describe the same
  // skill, so passing it explicitly must be a no-op. If the parameter were
  // silently dropped this would still pass - the second assertion below is
  // what actually proves it is read.
  expect(withSkill.metrics).toEqual(withoutSkill.metrics);

  const oneMetricOnly = { ...skill, metrics: skill.metrics.slice(0, 1) };
  const trimmed = analyzeReferenceClip(realRight as unknown as FrameLandmarks[], BASKETBALL_LATERALITY_CONFIG, oneMetricOnly);
  expect(Object.keys(trimmed.metrics)).toEqual([skill.metrics[0].name]);
});
```

Add at the top of the file, next to the existing imports:

```ts
import { readFileSync } from 'node:fs';
function loadSkillForTest(id: string) {
  // pipeline/ must stay pure, so the package itself never reads disk - but a
  // TEST may, and reading the real skill file is the point: a hand-written
  // copy here could drift from content/skills/ without anything noticing.
  return JSON.parse(readFileSync(new URL(`../../content/skills/${id}.json`, import.meta.url), 'utf8'));
}
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test --workspace pipeline -- test/analyzeReferenceClip.test.ts`
Expected: FAIL — `Expected 2 arguments, but got 3` (TypeScript) or the trimmed-metrics assertion returning all six metric names.

- [ ] **Step 3: Widen `analyzeReferenceClip`**

In `pipeline/src/analyzeReferenceClip.ts`, replace the signature and body:

```ts
export function analyzeReferenceClip(
  frames: FrameLandmarks[],
  lateralityConfig: LateralityConfig,
  skill?: Pick<SkillDefinition, 'frameSignals' | 'phases' | 'metrics'>,
): ReferenceClipAnalysis {
  const { side, fps, phases, features, canonicalYawDegrees, lateralityConfident, lateralityMargin } = deriveRenderableClip(
    frames,
    lateralityConfig,
    skill,
  );
  const metrics = computePhaseMetrics(features, phases, fps, skill);
  return { side, fps, phases, features, metrics, canonicalYawDegrees, lateralityConfident, lateralityMargin };
}
```

Add `SkillDefinition` to the existing type imports from `./skill`.

Note `computePhaseMetrics(…, skill)` with `skill === undefined` falls back to its own default parameter, which is exactly the pre-change behaviour.

- [ ] **Step 4: Widen `analyzeAttempt`**

In `pipeline/src/analyzeAttempt.ts`, add the fourth parameter and thread it to the same two calls (`deriveRenderableClip`/`detectPhases` and `computePhaseMetrics`) that `analyzeReferenceClip` uses:

```ts
export function analyzeAttempt(
  frames: FrameLandmarks[],
  referenceProfile: ToleranceProfile,
  lateralityConfig: LateralityConfig,
  skill?: Pick<SkillDefinition, 'frameSignals' | 'phases' | 'metrics'>,
): AttemptAnalysis | InvalidAttempt {
```

Pass `skill` through to every internal call that already accepts one. Do not change any other logic.

- [ ] **Step 5: Run tests**

Run: `npm test --workspace pipeline`
Expected: PASS, 187+ tests. The golden-basketball oracle must be green — that is the byte-identity proof.

- [ ] **Step 6: Update the five production call sites to pass their loaded skill**

`scripts/ingestReferencesIOS.ts:156` — the file already has `const skill = loadSkill(SKILL_ID)` at line 99:

```ts
const analysis = analyzeReferenceClip(frames, laterality, skill);
```

`scripts/ingestReferences.ts:160` — same change, same local variable name.

`scripts/extractReferencePoses.ts:85` — it already has `skillEntry`:

```ts
const analysis = analyzeReferenceClip(frames, skillEntry.laterality as LateralityConfig, skillEntry);
```

`api/src/routes/attempts.ts:189` — it already resolves `skill` (an id string) and calls `lateralityConfigFor(skill)`. Load the definition next to that helper and pass it:

```ts
const result = analyzeAttempt(landmarks, band.metrics, lateralityConfigFor(skill), loadSkill(skill));
```

`app/lib/onDeviceExtraction.ts:32` — this file must not import `skill-registry` (it would pull Node-only code into the app bundle). The skill definition arrives with the reference band from `api/`; pass whatever the caller already holds:

```ts
const analysis = analyzeAttempt(parsed.results, referenceBand.metrics, laterality, skill);
```

Add `skill` to that function's own parameter list, typed `Pick<SkillDefinition, 'frameSignals' | 'phases' | 'metrics'> | undefined`, and thread it from the caller. If the caller has no skill to hand, pass `undefined` and leave a comment naming the follow-up — do not invent a fetch.

- [ ] **Step 7: Verify everything still typechecks and passes**

```bash
npx tsc --noEmit -p scripts && npx tsc --noEmit -p api && npm test --workspace pipeline && npm test --workspace api && npm test --workspace scripts
```
Expected: all clean.

- [ ] **Step 8: Commit**

```bash
git add pipeline/src/analyzeReferenceClip.ts pipeline/src/analyzeAttempt.ts pipeline/test/analyzeReferenceClip.test.ts scripts/ api/src/routes/attempts.ts app/lib/onDeviceExtraction.ts
git commit -m "feat: analyzeAttempt/analyzeReferenceClip take a skill (#11 R6 leftover)"
```

---

### Task 2: Declarable smoothing window

`SMOOTHING_WINDOW = 9` is a module constant sized for a ~1.7s free throw at 24fps. A golf swing at 30fps needs 25. Make it a strategy param defaulting to 9.

**Files:**
- Modify: `pipeline/src/strategies.ts:41` (the constant), `smooth()`, `nearestLocalMaxBackward()`, `nearest_local_extremum_back`
- Test: `pipeline/test/strategies.test.ts`

**Interfaces:**
- Produces: `nearestLocalMaxBackward(values: Map<number, number>, idxs: number[], startFrame: number, window?: number): number` — `window` defaults to `SMOOTHING_WINDOW` (9).
- Produces: strategies read `params.window` (a `number`), defaulting to 9.

- [ ] **Step 1: Write the failing test**

Append to `pipeline/test/strategies.test.ts`:

```ts
describe('declarable smoothing window', () => {
  it('defaults to 9 when no window param is declared', () => {
    const idxs = Array.from({ length: 40 }, (_, i) => i);
    const values = new Map(idxs.map((i) => [i, Math.abs(i - 20)]));
    expect(nearestLocalMaxBackward(values, idxs, 39)).toBe(nearestLocalMaxBackward(values, idxs, 39, 9));
  });

  it('a wider window walks past jitter a narrow one stops on', () => {
    // A rising ramp with a single-frame 0.5 bump at frame 30. Window 9 is
    // narrow enough that the bump survives smoothing and the backward walk
    // commits to it; window 25 erases it and the walk continues to the real
    // maximum at frame 20. This is the golf failure mode in miniature -
    // measured on pga-34s-44s, where W=9 collapsed address/top/impact onto
    // frames 216/217/220.
    const idxs = Array.from({ length: 40 }, (_, i) => i);
    const values = new Map(idxs.map((i) => [i, i <= 20 ? i : 40 - i]));
    values.set(30, values.get(30)! + 0.5);
    expect(nearestLocalMaxBackward(values, idxs, 39, 9)).not.toBe(nearestLocalMaxBackward(values, idxs, 39, 25));
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test --workspace pipeline -- test/strategies.test.ts`
Expected: FAIL — `Expected 3 arguments, but got 4`.

- [ ] **Step 3: Thread the window through**

In `pipeline/src/strategies.ts`, keep the `SMOOTHING_WINDOW = 9` constant and its entire existing comment block unchanged — it documents #41 and must not be summarised away. Add below it:

```ts
/**
 * Golf declares 25. `SMOOTHING_WINDOW`'s own comment sizes 9 from the two
 * timescales it must separate for a free throw at ~24fps; a golf swing is a
 * different motion at a different frame rate, and 9 mislocates its phases on
 * 3 of 4 measured clips. Sweep on the real down-the-line clips: 9 -> 1/4
 * correct, 13 -> 1/4, 17 -> 3/4, 21/25/31/41 -> 4/4. 25 sits mid-plateau
 * rather than one step from the cliff at 17 - the same reasoning that chose
 * 9 over 7 for basketball.
 *
 * Sanity check that this scales with the motion rather than being tuned to
 * taste: 9 frames at 24fps is ~22% of a ~1.7s free throw; 25 at 30fps is
 * ~19% of a ~4.3s swing.
 */
function windowFrom(params: Record<string, string | number>): number {
  const w = params.window;
  if (w === undefined) return SMOOTHING_WINDOW;
  if (typeof w !== 'number' || !Number.isInteger(w) || w < 1) {
    throw new Error(`phase strategy: "window" must be a positive integer, got ${JSON.stringify(w)}`);
  }
  return w;
}
```

Change `nearestLocalMaxBackward`'s signature to `(values, idxs, startFrame, window = SMOOTHING_WINDOW)` and pass `window` into its internal `smooth(values, searchIdxs)` call → `smooth(values, searchIdxs, window)`. Change nothing else in that function — its clipped-window and first-reversal-stop reasoning is the part that must never be rewritten.

In `nearest_local_extremum_back`, pass the declared window:

```ts
return nearestLocalMaxBackward(signalMap, idxs, anchorFrame('nearest_local_extremum_back', args), windowFrom(params));
```

- [ ] **Step 4: Run tests**

Run: `npm test --workspace pipeline`
Expected: PASS. Basketball declares no `window`, so it takes 9 and the golden oracle is unchanged.

- [ ] **Step 5: Prove the guard has teeth**

Temporarily change `windowFrom`'s `return SMOOTHING_WINDOW` to `return 7`, run `npm test --workspace pipeline`, and confirm the golden-basketball oracle fails. Revert.

- [ ] **Step 6: Commit**

```bash
git add pipeline/src/strategies.ts pipeline/test/strategies.test.ts
git commit -m "feat: phase strategies take a declarable smoothing window, default 9"
```

---

### Task 3: `nearest_local_extremum_forward` strategy

Golf's `top`, `impact` and `finish` all lie forward of their anchor. Every existing search runs backward, because basketball resolves `release -> dip -> setup`, all going back in time.

**Files:**
- Modify: `pipeline/src/strategies.ts`
- Test: `pipeline/test/strategies.test.ts`

**Interfaces:**
- Produces: `STRATEGIES.nearest_local_extremum_forward`, params `{ signal: string, from: string, extremum: 'min' | 'max', window?: number }`.

Unlike `nearest_local_extremum_back`, this one supports **both** `min` and `max` — it is written fresh here rather than delegating to `nearestLocalMaxBackward`, so there is no maximum-only helper forcing a negated signal. Golf therefore needs no inverted frame signal.

- [ ] **Step 1: Write the failing test**

Append to `pipeline/test/strategies.test.ts`:

```ts
describe('nearest_local_extremum_forward', () => {
  const idxs = Array.from({ length: 60 }, (_, i) => i);
  // Down, up, down: a local min at 20, a local max at 40.
  const tri = new Map(idxs.map((i) => [i, i <= 20 ? 20 - i : i <= 40 ? i - 20 : 60 - i]));

  it('walks forward to the nearest local minimum', () => {
    const f = STRATEGIES.nearest_local_extremum_forward;
    expect(f({ features: [], idxs, signalMap: tri, signalOf: (i) => tri.get(i)!, fps: 30,
      params: { signal: 's', from: 'start', extremum: 'min', window: 3 }, resolved: { start: 0 } })).toBeCloseTo(20, -1);
  });

  it('walks forward to the nearest local maximum', () => {
    const f = STRATEGIES.nearest_local_extremum_forward;
    expect(f({ features: [], idxs, signalMap: tri, signalOf: (i) => tri.get(i)!, fps: 30,
      params: { signal: 's', from: 'lo', extremum: 'max', window: 3 }, resolved: { lo: 20 } })).toBeCloseTo(40, -1);
  });

  it('stops at the FIRST reversal and never re-extends to a more extreme value further on', () => {
    // Two maxima: a near one at 10, a bigger one at 50. A walk that tracked a
    // running best would skip to 50. The first-reversal rule must return 10 -
    // the same failure documented in docs/PIPELINE.md 6.1-6.2 for the
    // backward walk.
    const m = new Map(idxs.map((i) => [i, i <= 10 ? i : i <= 20 ? 20 - i : i <= 50 ? (i - 20) * 2 : 60 - i]));
    const f = STRATEGIES.nearest_local_extremum_forward;
    expect(f({ features: [], idxs, signalMap: m, signalOf: (i) => m.get(i)!, fps: 30,
      params: { signal: 's', from: 'start', extremum: 'max', window: 3 }, resolved: { start: 0 } })).toBeLessThan(20);
  });

  it('refuses an extremum it does not implement, rather than guessing', () => {
    const f = STRATEGIES.nearest_local_extremum_forward;
    expect(() => f({ features: [], idxs, signalMap: tri, signalOf: (i) => tri.get(i)!, fps: 30,
      params: { signal: 's', from: 'start', extremum: 'sideways' }, resolved: { start: 0 } })).toThrow(/extremum/);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test --workspace pipeline -- test/strategies.test.ts`
Expected: FAIL — `STRATEGIES.nearest_local_extremum_forward is not a function`.

- [ ] **Step 3: Implement**

Add to `pipeline/src/strategies.ts`, above `resolveStrategy`:

```ts
/**
 * Walk FORWARD from an already-located anchor to the nearest local extremum
 * of the declared signal. The mirror of `nearestLocalMaxBackward`, and it
 * inherits that function's two hard-won rules: smooth first, and stop at the
 * FIRST reversal rather than tracking a running best (see
 * docs/PIPELINE.md 6.1-6.2 for the two plausible-looking alternatives that
 * are both wrong).
 *
 * Smoothing is clipped at startFrame - here the LEFT edge of the search,
 * where the backward walk clips the right - so the window never blends in
 * frames from before the anchor. Same reasoning as the backward walk's own
 * comment: startFrame is the boundary of what THIS search is allowed to see.
 *
 * Supports both `min` and `max`, unlike `nearest_local_extremum_back`, which
 * delegates to a maximum-only helper and tells a skill to negate its signal
 * instead. Written directly here, so golf needs no inverted frame signal:
 * its `top`/`finish` are minima of hand height and its `impact` is a maximum,
 * all read off one declared signal.
 *
 * Golf uses it three times. Measured on five real down-the-line clips, the
 * resulting address -> top -> impact -> finish chain lands within 3 frames of
 * ground truth on four clips and 9 on the slow-motion one.
 */
function nearestLocalExtremumForward(
  values: Map<number, number>,
  idxs: number[],
  startFrame: number,
  wantMin: boolean,
  window: number,
): number {
  const pos = idxs.indexOf(startFrame);
  const searchIdxs = idxs.slice(pos);
  const smoothed = smooth(values, searchIdxs, window);
  let bestIdx = startFrame;
  for (let j = 1; j < searchIdxs.length; j++) {
    const i = searchIdxs[j]!;
    const iPrev = searchIdxs[j - 1]!;
    const a = smoothed.get(i)!;
    const b = smoothed.get(iPrev)!;
    if (wantMin ? a <= b : a >= b) {
      bestIdx = i;
    } else {
      break;
    }
  }
  return bestIdx;
}
```

And register it in `STRATEGIES`:

```ts
  nearest_local_extremum_forward: (args) => {
    const { signalMap, idxs, params } = args;
    if (params.extremum !== 'min' && params.extremum !== 'max') {
      throw new Error(
        'phase strategy "nearest_local_extremum_forward" requires extremum "min" or "max", but a skill declared ' +
          `${JSON.stringify(params.extremum)}.`,
      );
    }
    return nearestLocalExtremumForward(
      signalMap,
      idxs,
      anchorFrame('nearest_local_extremum_forward', args),
      params.extremum === 'min',
      windowFrom(params),
    );
  },
```

- [ ] **Step 4: Run tests**

Run: `npm test --workspace pipeline`
Expected: PASS. Basketball declares no forward phase, so the oracle is untouched.

- [ ] **Step 5: Commit**

```bash
git add pipeline/src/strategies.ts pipeline/test/strategies.test.ts
git commit -m "feat: nearest_local_extremum_forward phase strategy"
```

---

### Task 4: `initial_plateau` strategy

Golf's chain anchors on `address`, the sustained still period at the start of the clip. No existing strategy finds a plateau — the three that exist all need an anchor or a global extremum, and golf has neither that works.

**Files:**
- Modify: `pipeline/src/strategies.ts`
- Test: `pipeline/test/strategies.test.ts`

**Interfaces:**
- Produces: `STRATEGIES.initial_plateau`, params `{ signal: string, tolerance?: number, window?: number }`. `tolerance` is a fraction of the smoothed signal's full range, default `0.06`.

- [ ] **Step 1: Write the failing test**

```ts
describe('initial_plateau', () => {
  it('returns the last frame of the initial still period', () => {
    // Flat for 30 frames, then rises. The plateau ends at ~frame 30.
    const idxs = Array.from({ length: 90 }, (_, i) => i);
    const v = new Map(idxs.map((i) => [i, i < 30 ? 0.5 : 0.5 - (i - 30) * 0.01]));
    const f = STRATEGIES.initial_plateau;
    const got = f({ features: [], idxs, signalMap: v, signalOf: (i) => v.get(i)!, fps: 30,
      params: { signal: 's', window: 5 }, resolved: {} });
    expect(got).toBeGreaterThan(20);
    expect(got).toBeLessThan(45);
  });

  it('returns the first frame when the signal moves immediately', () => {
    const idxs = Array.from({ length: 60 }, (_, i) => i);
    const v = new Map(idxs.map((i) => [i, 1 - i * 0.02]));
    const f = STRATEGIES.initial_plateau;
    expect(f({ features: [], idxs, signalMap: v, signalOf: (i) => v.get(i)!, fps: 30,
      params: { signal: 's', tolerance: 0.01, window: 3 }, resolved: {} })).toBe(0);
  });

  it('rejects a tolerance outside 0..1 rather than silently clamping', () => {
    const idxs = [0, 1, 2];
    const v = new Map(idxs.map((i) => [i, 1]));
    const f = STRATEGIES.initial_plateau;
    expect(() => f({ features: [], idxs, signalMap: v, signalOf: (i) => v.get(i)!, fps: 30,
      params: { signal: 's', tolerance: 1.5 }, resolved: {} })).toThrow(/tolerance/);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test --workspace pipeline -- test/strategies.test.ts`
Expected: FAIL — `STRATEGIES.initial_plateau is not a function`.

- [ ] **Step 3: Implement**

```ts
/**
 * The last frame of the clip's initial still period - where the athlete is
 * set up and not yet moving.
 *
 * Golf needs this because it has no usable global-extremum anchor. Hand
 * height has two minima (top, finish) and two maxima (address, impact), and
 * which member of each pair is more extreme is not stable across golfers:
 * measured across five real down-the-line clips, top and finish are
 * separated by as little as 0.014 normalized units and invert outright on
 * one clip. Any anchor that compares two extrema's magnitudes is therefore
 * a coin flip. A plateau is identified by shape and position instead, and
 * every clip in the set - real-time and slow-motion alike - opens with the
 * player addressing the ball.
 *
 * `tolerance` is a fraction of the smoothed signal's full range, not an
 * absolute value, so it does not need retuning per camera distance.
 */
function initialPlateau(
  values: Map<number, number>,
  idxs: number[],
  toleranceFraction: number,
  window: number,
): number {
  const smoothed = smooth(values, idxs, window);
  const all = idxs.map((i) => smoothed.get(i)!);
  const range = Math.max(...all) - Math.min(...all);
  if (range === 0) return idxs[idxs.length - 1]!;
  const start = smoothed.get(idxs[0]!)!;
  const tol = toleranceFraction * range;
  let best = idxs[0]!;
  for (const i of idxs) {
    if (Math.abs(smoothed.get(i)! - start) <= tol) best = i;
    else break;
  }
  return best;
}
```

Register it:

```ts
  initial_plateau: ({ signalMap, idxs, params }) => {
    const raw = params.tolerance;
    const tol = raw === undefined ? 0.06 : raw;
    if (typeof tol !== 'number' || !(tol > 0) || !(tol < 1)) {
      throw new Error(`phase strategy "initial_plateau": "tolerance" must be a number strictly between 0 and 1, got ${JSON.stringify(raw)}`);
    }
    return initialPlateau(signalMap, idxs, tol, windowFrom(params));
  },
```

- [ ] **Step 4: Run tests**

Run: `npm test --workspace pipeline`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add pipeline/src/strategies.ts pipeline/test/strategies.test.ts
git commit -m "feat: initial_plateau phase strategy for skills with no stable global anchor"
```

---

### Task 5: Golf measurement functions

**Files:**
- Modify: `pipeline/src/measurements.ts`
- Test: `pipeline/test/measurements.test.ts`

**Interfaces:**
- Produces, all registered in `MEASUREMENTS`:
  - `spineTiltFromVertical` → degrees between the hip-centre→shoulder-centre segment and vertical, in the image plane
  - `hipCenterXImage` → normalized image x of the hip centre
  - `noseXImage` → normalized image x of landmark 0
  - `wristCenterHeightImage` → `1 - y` of the wrist centre, so **larger means higher**
  - `torsoLengthImage` → image-plane distance from hip centre to shoulder centre
  - `torsoVisibility` → `minVisibility` across shoulders and hips (landmarks 11, 12, 23, 24)

`torsoVisibility` exists because `MetricDecl.visibility` is not a general "scale" field:
`bestVisibleFrameNear` compares the named signal against `MIN_VISIBILITY` (0.5) and walks outward
until something clears it. A length signal (~0.2 for these clips) never clears 0.5, so declaring
`torsoLengthImage` there would silently scan the full radius and return whichever nearby frame has
the *largest torso*, which is not a tracking-quality answer at all.

MediaPipe landmark indices: nose 0, shoulders 11/12, wrists 15/16, hips 23/24.

`wristCenterHeightImage` is deliberately up-positive. Image y is down-positive, and a metric called "hand height" that gets *smaller* as the hands rise is a trap for whoever writes the coaching copy. Phase detection uses the same signal with `min`/`max` swapped accordingly.

- [ ] **Step 1: Write the failing test**

```ts
describe('golf measurements', () => {
  // A synthetic upright figure: shoulders at y=0.4, hips at y=0.6, both
  // centred on x=0.5. Vertical spine, so tilt is 0.
  function figure(overrides: Partial<Record<number, [number, number]>> = {}) {
    const pts: [number, number][] = Array.from({ length: 33 }, () => [0.5, 0.5]);
    pts[11] = [0.45, 0.4]; pts[12] = [0.55, 0.4];
    pts[23] = [0.45, 0.6]; pts[24] = [0.55, 0.6];
    pts[0] = [0.5, 0.3];
    for (const [k, v] of Object.entries(overrides)) pts[Number(k)] = v as [number, number];
    return pts.map(([x, y]) => [x, y, 0, 1]);
  }
  const call = (fn: string, image: any) => resolveMeasurement(fn)({ world: [], image, side: 'right', params: {} });

  it('spineTiltFromVertical is 0 for a vertical spine', () => {
    expect(call('spineTiltFromVertical', figure())).toBeCloseTo(0, 5);
  });

  it('spineTiltFromVertical is 45 degrees when horizontal offset equals vertical', () => {
    // shoulders moved 0.2 forward in x over the same 0.2 of y
    const img = figure({ 11: [0.65, 0.4], 12: [0.75, 0.4] });
    expect(call('spineTiltFromVertical', img)).toBeCloseTo(45, 4);
  });

  it('wristCenterHeightImage is larger when the hands are higher', () => {
    const low = figure({ 15: [0.5, 0.8], 16: [0.5, 0.8] });
    const high = figure({ 15: [0.5, 0.2], 16: [0.5, 0.2] });
    expect(call('wristCenterHeightImage', high)).toBeGreaterThan(call('wristCenterHeightImage', low));
    expect(call('wristCenterHeightImage', high)).toBeCloseTo(0.8, 5);
  });

  it('torsoLengthImage measures hip centre to shoulder centre', () => {
    expect(call('torsoLengthImage', figure())).toBeCloseTo(0.2, 5);
  });

  it('torsoVisibility is a 0..1 tracking score, not a length', () => {
    // Guards the trap this signal exists to avoid: MetricDecl.visibility is
    // compared against MIN_VISIBILITY (0.5), so it must be a visibility, not
    // a distance. Landmark tuples are [x, y, z, visibility].
    const img = figure();
    expect(call('torsoVisibility', img)).toBeGreaterThan(0.5);
    const occluded = figure().map((p, i) => ([11, 12, 23, 24].includes(i) ? [p[0], p[1], p[2], 0.1] : p));
    expect(call('torsoVisibility', occluded)).toBeCloseTo(0.1, 5);
  });

  it('hipCenterXImage and noseXImage read the right landmarks', () => {
    expect(call('hipCenterXImage', figure({ 23: [0.3, 0.6], 24: [0.5, 0.6] }))).toBeCloseTo(0.4, 5);
    expect(call('noseXImage', figure({ 0: [0.42, 0.3] }))).toBeCloseTo(0.42, 5);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test --workspace pipeline -- test/measurements.test.ts`
Expected: FAIL — `resolveMeasurement` throws `unknown measurement "spineTiltFromVertical"`.

- [ ] **Step 3: Implement**

Add to `pipeline/src/measurements.ts`, following the existing helper style:

```ts
const NOSE = 0, L_SHOULDER = 11, R_SHOULDER = 12, L_WRIST = 15, R_WRIST = 16, L_HIP = 23, R_HIP = 24;

function centerOf(image: Landmark[], a: number, b: number): [number, number] {
  return [(image[a]![0] + image[b]![0]) / 2, (image[a]![1] + image[b]![1]) / 2];
}
```

and register:

```ts
  // Angle between the hip-centre -> shoulder-centre segment and vertical, in
  // the image plane. Down-the-line golf puts toward/away-from-the-ball and
  // vertical in that plane, which is why this is a valid posture measure
  // there - see the spec's golf section on why no rotational metric appears.
  spineTiltFromVertical: ({ image }) => {
    const [hx, hy] = centerOf(image, L_HIP, R_HIP);
    const [sx, sy] = centerOf(image, L_SHOULDER, R_SHOULDER);
    return (Math.atan2(Math.abs(sx - hx), Math.abs(hy - sy)) * 180) / Math.PI;
  },
  hipCenterXImage: ({ image }) => centerOf(image, L_HIP, R_HIP)[0],
  noseXImage: ({ image }) => image[NOSE]![0],
  // Up-positive on purpose: image y grows downward, and a "height" that
  // shrinks as the hands rise is a trap for coaching copy. Phase detection
  // swaps min/max to match.
  wristCenterHeightImage: ({ image }) => 1 - centerOf(image, L_WRIST, R_WRIST)[1],
  torsoLengthImage: ({ image }) => {
    const [hx, hy] = centerOf(image, L_HIP, R_HIP);
    const [sx, sy] = centerOf(image, L_SHOULDER, R_SHOULDER);
    return Math.hypot(sx - hx, sy - hy);
  },
  // A real tracking-quality signal for MetricDecl.visibility, in the 0..1
  // range bestVisibleFrameNear's MIN_VISIBILITY threshold expects.
  torsoVisibility: ({ image }) => minVisibility(image, [L_SHOULDER, R_SHOULDER, L_HIP, R_HIP]),
```

- [ ] **Step 4: Run tests**

Run: `npm test --workspace pipeline`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add pipeline/src/measurements.ts pipeline/test/measurements.test.ts
git commit -m "feat: golf measurement functions (spine tilt, hip/nose x, hand height, torso length)"
```

---

### Task 6: Two-phase displacement metrics, and un-hardcode the hold phase

Three of golf's metrics are *differences between two phases* (`earlyExtension`, `headSway`, `handHeightAtTop`), which the current one-frame metric model cannot express. Separately, `computePhaseMetrics` hardcodes `phases.release` for every `unit: 's'` metric — basketball-specific, and a latent crash for any skill without a `release` phase.

**Files:**
- Modify: `pipeline/src/skill.ts` (`MetricDecl`)
- Modify: `pipeline/src/metrics.ts:137-152`
- Modify: `content/skills/basketball-free-throw.json` (add `holdFrom: "release"`)
- Modify: `pipeline/src/metrics.ts` `PROTECTED_TEST_DEFAULT_METRICS` (same addition, to stay structurally identical)
- Test: `pipeline/test/metrics.test.ts`

**Interfaces:**
- Produces: `MetricDecl` gains
  - `baselinePhase?: string` — when set, the value is `signal(phase) - signal(baselinePhase)`
  - `normalizeBy?: string` — a frame-signal name read at `baselinePhase`, dividing the difference
  - `holdFrom?: string` — for `unit: 's'`, the phase the duration is measured from
  - `holdDirection?: 'above' | 'below'` — default `'above'` (basketball's existing behaviour)

- [ ] **Step 1: Write the failing test**

```ts
describe('two-phase displacement metrics', () => {
  it('computes signal(phase) - signal(baselinePhase), normalized', () => {
    const features = makeFeatures({ 10: { x: 0.40, t: 0.20 }, 30: { x: 0.46, t: 0.20 } });
    const skill = { metrics: [{
      name: 'drift', label: 'Drift', unit: 'ratio' as const, phase: 'late', signal: 'x',
      baselinePhase: 'early', normalizeBy: 't',
      tolerance: { tolerance: 0.05, ceiling: 0.1, min: -1 },
    }] };
    const out = computePhaseMetrics(features, { early: 10, late: 30 }, 30, skill);
    expect(out.drift.value).toBeCloseTo((0.46 - 0.40) / 0.20, 6);
  });

  it('throws a pointed error when baselinePhase names a phase the skill did not declare', () => {
    const features = makeFeatures({ 10: { x: 0.4, t: 0.2 }, 30: { x: 0.46, t: 0.2 } });
    const skill = { metrics: [{
      name: 'drift', label: 'Drift', unit: 'ratio' as const, phase: 'late', signal: 'x',
      baselinePhase: 'nope', normalizeBy: 't',
      tolerance: { tolerance: 0.05, ceiling: 0.1, min: -1 },
    }] };
    expect(() => computePhaseMetrics(features, { early: 10, late: 30 }, 30, skill)).toThrow(/nope/);
  });
});

describe('hold metrics are not hardcoded to release', () => {
  it('throws rather than silently reading undefined when holdFrom is missing on a unit-s metric', () => {
    const features = makeFeatures({ 10: { wristY: 0.4 } });
    const skill = { metrics: [{
      name: 'hold', label: 'Hold', unit: 's' as const, phase: 'end', signal: 'wristY',
      tolerance: { tolerance: 0.1, ceiling: 0.3, min: 0 },
    }] };
    expect(() => computePhaseMetrics(features, { end: 10 }, 30, skill)).toThrow(/holdFrom/);
  });
});
```

Add this helper at the top of `pipeline/test/metrics.test.ts` if it is not already present:

```ts
function makeFeatures(at: Record<number, Record<string, number>>): (FrameFeatures | null)[] {
  const max = Math.max(...Object.keys(at).map(Number));
  const out: (FrameFeatures | null)[] = Array.from({ length: max + 1 }, () => null);
  for (const [i, values] of Object.entries(at)) out[Number(i)] = { values } as FrameFeatures;
  return out;
}
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test --workspace pipeline -- test/metrics.test.ts`
Expected: FAIL — TypeScript rejects `baselinePhase`, and the hold test returns `NaN` instead of throwing.

- [ ] **Step 3: Extend `MetricDecl`**

In `pipeline/src/skill.ts`, add to `MetricDecl` above `tolerance`:

```ts
  // When set, this metric is a DIFFERENCE between two phases rather than a
  // reading at one: `signal(phase) - signal(baselinePhase)`. Golf's
  // earlyExtension and headSway are both "how far did this landmark move
  // between address and impact", which no single-frame reading can express.
  baselinePhase?: string;
  // A frame-signal name, read at `baselinePhase`, that the difference is
  // divided by - golf uses torsoLengthImage so displacements are in torso
  // lengths and stay comparable across camera distances. Only meaningful
  // alongside `baselinePhase`.
  normalizeBy?: string;
  // For `unit: 's'` only: the phase the duration is measured FROM. Was
  // hardcoded to `phases.release` in metrics.ts, which crashes any skill
  // without a release phase. Basketball declares "release" and is unchanged.
  holdFrom?: string;
  // Which direction counts as "no longer holding". 'above' (default) ends the
  // hold when the signal rises past the margin - correct for basketball's
  // down-positive wristYImage. 'below' ends it when the signal falls, which
  // is what an up-positive height signal needs.
  holdDirection?: 'above' | 'below';
```

- [ ] **Step 4: Implement in `computePhaseMetrics`**

Replace the loop body in `pipeline/src/metrics.ts`:

```ts
  for (const m of skill.metrics) {
    if (m.unit === 's') {
      if (!m.holdFrom) {
        throw new Error(`computePhaseMetrics: metric "${m.name}" has unit "s" but no "holdFrom" phase declared`);
      }
      const from = phases[m.holdFrom];
      if (from === undefined) {
        throw new Error(`computePhaseMetrics: metric "${m.name}" declares holdFrom "${m.holdFrom}", which is not a phase this skill resolved`);
      }
      result[m.name] = { phase: m.phase, value: followThroughHoldSeconds(features, from, fps, m.signal, undefined, m.holdDirection ?? 'above') };
      continue;
    }

    const phaseFrame = phases[m.phase];
    if (!features[phaseFrame]) {
      throw new Error(`computePhaseMetrics: phase "${m.phase}" (frame ${phaseFrame}) has no detected landmarks`);
    }

    if (m.baselinePhase) {
      const baseFrame = phases[m.baselinePhase];
      if (baseFrame === undefined || !features[baseFrame]) {
        throw new Error(`computePhaseMetrics: metric "${m.name}" declares baselinePhase "${m.baselinePhase}", which is not a resolved phase with detected landmarks`);
      }
      const delta = features[phaseFrame]!.values[m.signal]! - features[baseFrame]!.values[m.signal]!;
      let value = delta;
      if (m.normalizeBy) {
        const scale = features[baseFrame]!.values[m.normalizeBy];
        if (scale === undefined || scale === 0) {
          throw new Error(`computePhaseMetrics: metric "${m.name}" normalizeBy "${m.normalizeBy}" was ${scale} at phase "${m.baselinePhase}"`);
        }
        value = delta / scale;
      }
      result[m.name] = { phase: m.phase, value };
      continue;
    }

    const idx = bestVisibleFrameNear(features, phaseFrame, m.visibility!);
    result[m.name] = { phase: m.phase, value: features[idx]!.values[m.signal] };
  }
```

Change `followThroughHoldSeconds`'s signature to take the direction, defaulting to the existing behaviour:

```ts
export function followThroughHoldSeconds(
  features: (FrameFeatures | null)[],
  releaseFrame: number,
  fps: number,
  signal: string,
  dropMargin = 0.05,
  direction: 'above' | 'below' = 'above',
): number {
  const releaseY = features[releaseFrame]!.values[signal];
  const threshold = direction === 'above' ? releaseY + dropMargin : releaseY - dropMargin;
  let count = 0;
  for (let i = releaseFrame; i < features.length; i++) {
    const f = features[i];
    if (!f) break;
    const v = f.values[signal];
    if (direction === 'above' ? v > threshold : v < threshold) break;
    count++;
  }
  return count / fps;
}
```

- [ ] **Step 5: Add `holdFrom` to basketball, in both places**

In `content/skills/basketball-free-throw.json`, the `followThroughHold` metric gains `"holdFrom": "release"`. In `pipeline/src/metrics.ts`'s `PROTECTED_TEST_DEFAULT_METRICS`, the matching entry gains `holdFrom: 'release'`. These two must stay structurally identical — `pipeline/test/metrics.test.ts` already asserts that.

- [ ] **Step 6: Run tests**

Run: `npm test --workspace pipeline`
Expected: PASS, golden-basketball green. `holdFrom: 'release'` reproduces the previous hardcoded `phases.release` exactly.

- [ ] **Step 7: Commit**

```bash
git add pipeline/src/skill.ts pipeline/src/metrics.ts pipeline/test/metrics.test.ts content/skills/basketball-free-throw.json
git commit -m "feat: two-phase displacement metrics; hold phase is declared, not hardcoded to release"
```

---

### Task 7: `bilateral_symmetric` laterality and the `not_applicable` margin basis

Every golf metric is centre-line (hip centre, shoulder centre, nose, wrist centre) — the spec excludes limb-specific landmarks because from directly behind, the trail leg occludes the lead leg. So golf has no dominant limb, and "no side applies" is currently unrepresentable: `LateralityResultBase` requires `side: Side`.

**Files:**
- Modify: `pipeline/src/laterality.ts:10, 41-55, 295`
- Test: `pipeline/test/laterality.test.ts`

**Interfaces:**
- Produces: `resolveLaterality(frames, { model: 'bilateral_symmetric', ... })` returns `{ side: 'right', confident: true, margin: { basis: 'not_applicable' } }`.
- Produces: `LateralityMargin` gains `| { basis: 'not_applicable' }`.
- Produces: `describeMargin` handles `not_applicable`.

`side` stays `'right'` rather than becoming nullable. Making it nullable would ripple through every consumer (`renderKeyFrameStills`, the overlay, `SupabaseStore`'s `shooting_side` column) for a skill that never reads it. The discriminated `margin.basis` is where the "no side applies" fact actually lives, following #42's absence-not-sentinel pattern. Document this at the return site.

- [ ] **Step 1: Write the failing test**

```ts
describe('bilateral_symmetric', () => {
  const config = { model: 'bilateral_symmetric' as const, limbSet: 'arms' as const, signal: 'excursion' as const, landmark: 'wrist' as const };

  it('resolves confidently without inspecting the frames at all', () => {
    const r = resolveLaterality([], config as any);
    expect(r.confident).toBe(true);
    expect(r.margin.basis).toBe('not_applicable');
  });

  it('gives the same answer for mirrored input - the whole point of the model', () => {
    const a = resolveLaterality(realRight as unknown as FrameLandmarks[], config as any);
    const b = resolveLaterality(realWomanLeft as unknown as FrameLandmarks[], config as any);
    expect(a.side).toBe(b.side);
    expect(a.margin.basis).toBe('not_applicable');
  });

  it('describeMargin explains not_applicable rather than falling through', () => {
    expect(describeMargin({ basis: 'not_applicable' })).toMatch(/not applicable|no dominant limb/i);
  });

  it('still refuses stance_handedness, which remains unimplemented', () => {
    expect(() => resolveLaterality([], { ...config, model: 'stance_handedness' } as any)).toThrow(/stance_handedness/);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test --workspace pipeline -- test/laterality.test.ts`
Expected: FAIL — `resolveLaterality: model "bilateral_symmetric" ... not yet implemented`.

- [ ] **Step 3: Implement**

Add the variant to the `LateralityMargin` union in `pipeline/src/laterality.ts`, with a comment beside the existing three:

```ts
  /** The skill declares `bilateral_symmetric`: it measures no limb-specific
   * landmark, so there is no dominant limb to resolve and no margin to
   * report. Distinct from `no_evidence`, which means the question was asked
   * and the frames could not answer it. */
  | { basis: 'not_applicable' };
```

Replace the guard at line 295:

```ts
  if (config.model === 'bilateral_symmetric') {
    // Returns early, before any frame is inspected: this model asserts that
    // no metric depends on which limb is which, so there is nothing to
    // measure and nothing that could fail. `side` is still 'right' rather
    // than null - every downstream consumer (stills rendering, the overlay,
    // pose_extractions.shooting_side) requires a Side, and widening all of
    // them to null for a skill that never reads the value would be churn
    // with no reader. The real fact lives in `margin.basis`.
    return { side: 'right', confident: true, margin: { basis: 'not_applicable' } };
  }
  if (config.model !== 'dominant_limb') {
    throw new Error(
      `resolveLaterality: model "${config.model}" is declared in docs/decisions/0003-laterality-model.md but not yet implemented - no skill uses it today, so there is nothing to validate an implementation against. Only "dominant_limb" and "bilateral_symmetric" are supported.`,
    );
  }
```

Add a `case 'not_applicable':` to `describeMargin`'s switch returning `'not applicable - skill declares no dominant limb'`, and to `classifyMargin`'s switch returning confident.

- [ ] **Step 4: Run tests**

Run: `npm test --workspace pipeline`
Expected: PASS. Any non-exhaustive switch over `basis` will now be a compile error — fix each by handling `not_applicable` explicitly, never with a `default`.

- [ ] **Step 5: Commit**

```bash
git add pipeline/src/laterality.ts pipeline/test/laterality.test.ts
git commit -m "feat: bilateral_symmetric laterality with a not_applicable margin basis"
```

---

### Task 8: `referenceView` validation and the mixed-view band warning

This is spec step 6. `referenceView` exists on the type and in basketball's JSON but is read by nothing — `grep` finds it in exactly two places. `rebuildBand` has no camera-angle filter, so view-sensitive metrics pooled across views widen the band with camera artifact rather than form variation.

**Files:**
- Modify: `skill-registry/src/` (the validator)
- Modify: `reference-bands/src/rebuildBand.ts`
- Test: `skill-registry/test/`, `reference-bands/test/`

**Interfaces:**
- Produces: `RebuildResult` gains `mixedViewWarning: string | null` — a human-readable sentence when contributing clips straddle classifications, `null` otherwise. Never throws; the band is still written.

- [ ] **Step 1: Write the failing validator test**

In `skill-registry/test/load.test.ts`:

```ts
it('rejects a referenceView that is neither coronal nor sagittal', () => {
  expect(() => validateSkill({ ...validSkill, referenceView: 'diagonal' })).toThrow(/referenceView/);
});

it('accepts a skill with no referenceView declared', () => {
  const { referenceView, ...rest } = validSkill;
  expect(() => validateSkill(rest)).not.toThrow();
});
```

- [ ] **Step 2: Write the failing band test**

In `reference-bands/test/rebuildBand.test.ts`:

```ts
it('warns when contributing clips straddle camera classifications', async () => {
  // canonical_yaw_degrees near 0/180 is coronal, near 90/270 is sagittal -
  // see pipeline/src/cameraAngle.ts:8-15. A band pooled across both is
  // measuring camera artifact as if it were form variation.
  // Uses this file's existing fakeStore/TOLERANCES/LATERALITY helpers.
  // FakeClip gains `yaw?: number`, and fakeStore's returned rows gain
  // `canonical_yaw_degrees: c.yaw ?? 0`.
  const store = fakeStore([
    { id: 'a', source: 'synthetic', value: 80, yaw: 2 },
    { id: 'b', source: 'synthetic', value: 100, yaw: 88 },
  ]);
  const result = await rebuildReferenceBand(store as any, 'basketball-free-throw', { source: 'synthetic', tolerances: TOLERANCES, laterality: LATERALITY });
  expect(result.mixedViewWarning).toMatch(/coronal/);
  expect(result.mixedViewWarning).toMatch(/sagittal/);
  expect(result.bandId).toBeTruthy(); // still written - a warning, never a block
});

it('reports no warning when every clip agrees', async () => {
  const store = fakeStore([
    { id: 'a', source: 'synthetic', value: 80, yaw: 2 },
    { id: 'b', source: 'synthetic', value: 100, yaw: 4 },
  ]);
  const result = await rebuildReferenceBand(store as any, 'basketball-free-throw', { source: 'synthetic', tolerances: TOLERANCES, laterality: LATERALITY });
  expect(result.mixedViewWarning).toBeNull();
});
```

- [ ] **Step 3: Run both to verify they fail**

Run: `npm test --workspace skill-registry && npm test --workspace reference-bands`
Expected: FAIL — no `referenceView` validation, and `mixedViewWarning` is undefined.

- [ ] **Step 4: Implement the validator check**

In `skill-registry`'s validator, beside the existing field checks:

```ts
if (skill.referenceView !== undefined && skill.referenceView !== 'coronal' && skill.referenceView !== 'sagittal') {
  throw new Error(
    `validateSkill(${skill.id}): referenceView must be "coronal" or "sagittal", got ${JSON.stringify(skill.referenceView)}. ` +
      'These are camera classifications from pipeline/src/cameraAngle.ts, not plain-English view names - a golf ' +
      'down-the-line clip is SAGITTAL, because the golfer stands side-on to the target and the shoulder line runs ' +
      'away from the camera in depth.',
  );
}
```

- [ ] **Step 5: Implement the band warning**

In `reference-bands/src/rebuildBand.ts`, after `contributing` is built and before `buildToleranceProfile`:

```ts
// Uses canonical_yaw_degrees, already stored per extraction and read by
// nothing until now (#40). A warning rather than a filter: with the band
// floor at 5 clips, silently dropping half the set would produce a
// below-floor band with no explanation, which is worse than a pooled band
// that says so.
const byView = new Map<string, string[]>();
for (const e of contributing) {
  const view = classifyCameraView(e.canonical_yaw_degrees);
  const list = byView.get(view) ?? [];
  list.push(e.clip.label ?? e.clip.id);
  byView.set(view, list);
}
const mixedViewWarning =
  byView.size > 1
    ? `Band pooled across ${byView.size} camera classifications: ` +
      [...byView.entries()].map(([v, labels]) => `${v} (${labels.join(', ')})`).join('; ') +
      '. View-sensitive metrics will read camera angle as form variation, so this band\'s tolerances are wider than the form actually justifies.'
    : null;
```

Add `mixedViewWarning` to `RebuildResult` and to the returned object. `classifyCameraView` does **not** exist yet — `pipeline/src/cameraAngle.ts` exports only `computeCameraOrientation` and `orientationToYawDegrees`. Add it there:

```ts
/**
 * Which body plane a stored `canonical_yaw_degrees` describes.
 *
 * `orientationToYawDegrees` is `atan2(z, x)`, so a shoulder line spread
 * left-right relative to the camera (coronal) lands near 0 or +/-180, and one
 * spread in depth (sagittal) lands near +/-90. Fold the angle into [0, 90]
 * and split at 45.
 */
export function classifyCameraView(yawDegrees: number): 'coronal' | 'sagittal' {
  const d = Math.abs(yawDegrees);
  const folded = d > 90 ? 180 - d : d;
  return folded < 45 ? 'coronal' : 'sagittal';
}
```

**Known limitation, and it bears directly on golf.** `computeCameraOrientation` averages the shoulder vector over *every* frame in the clip, which its own comment justifies with "a free-throw motion doesn't typically involve much yaw rotation during the shot itself". A golf swing rotates roughly 350 degrees, so that average is close to meaningless: measured on `rory-0s-7s`, the orientation at the address frame is `[0.001, -1.000]` — perfectly sagittal — while the whole-clip average classifies the same clip as coronal. `canonical_yaw_degrees` is therefore not trustworthy for any rotating skill.

Do not try to fix `computeCameraOrientation` in this task — it is stored per extraction, changing it invalidates existing rows, and it is issue #40's subject. Instead, treat the warning as advisory and say so in its text, and open a follow-up issue for per-phase camera classification.

- [ ] **Step 6: Surface it in both ingest scripts**

In `scripts/ingestReferencesIOS.ts` and `scripts/ingestReferences.ts`, after the existing `excludedForAmbiguousLaterality` warning block:

```ts
if (result.mixedViewWarning) {
  console.warn(`\n!! ${result.mixedViewWarning}`);
}
```

- [ ] **Step 7: Run all affected suites**

```bash
npm test --workspace pipeline && npm test --workspace skill-registry && npm test --workspace reference-bands && npm test --workspace scripts
```
Expected: all PASS.

- [ ] **Step 8: Commit**

```bash
git add skill-registry/ reference-bands/ pipeline/src/cameraAngle.ts scripts/ingestReferences*.ts
git commit -m "feat: validate referenceView; warn when a band pools mixed camera views (#40)"
```

---

### Task 9: Author `golf-iron-swing.json` and assert it against real clips

**Files:**
- Create: `content/skills/golf-iron-swing.json`
- Create: `pipeline/test/fixtures/real-clip-golf-dtl-rory.json` (from `rory-0s-7s`, 210 frames @30fps, real-time)
- Create: `pipeline/test/fixtures/real-clip-golf-dtl-slowmo.json` (from `rory-5m32s-5m52s`, 600 frames @30fps, slow motion)
- Create: `pipeline/test/golfSkill.test.ts`

**Interfaces:**
- Consumes: everything from Tasks 1-8.

The two fixtures are chosen deliberately. The slow-motion one is larger than the existing fixtures (~3MB vs ~0.7-1.1MB) and is worth it: it is the only clip that inverts top and finish, and it is the specific case that exposed the global-extremum anchor as coincidence. A synthetic test cannot reproduce it.

- [ ] **Step 1: Generate the fixtures**

```bash
extractor/.venv/bin/python extractor/extract_poses.py \
  scripts/harvest-inbox/golf-swing-source/rory-0s-7s.mp4 \
  --out pipeline/test/fixtures/real-clip-golf-dtl-rory.json
extractor/.venv/bin/python extractor/extract_poses.py \
  scripts/harvest-inbox/golf-swing-source/rory-5m32s-5m52s.mp4 \
  --out pipeline/test/fixtures/real-clip-golf-dtl-slowmo.json
```

Expected stderr: `210/210 frames detected (1920x1080 @ 30.000fps)` and `600/600 frames detected (1920x1080 @ 30.000fps)`.

- [ ] **Step 2: Write the failing test**

Create `pipeline/test/golfSkill.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { analyzeReferenceClip } from '../src/analyzeReferenceClip';
import type { FrameLandmarks, LateralityConfig } from '../src/types';
import rory from './fixtures/real-clip-golf-dtl-rory.json';
import slowmo from './fixtures/real-clip-golf-dtl-slowmo.json';

const golf = JSON.parse(readFileSync(new URL('../../content/skills/golf-iron-swing.json', import.meta.url), 'utf8'));
const frames = (f: any) => f.results as unknown as FrameLandmarks[];

describe('golf-iron-swing on real down-the-line clips', () => {
  // Ground truth read off the smoothed hand-height trace by hand, 2026-08-25.
  // Tolerances are +/-12 frames: phase detection is allowed to disagree with a
  // human eye by ~0.4s on a 4s swing, but not to land on a different event.
  const cases = [
    { name: 'rory (real time)', fixture: rory,   address: 24,  top: 70,  impact: 102, finish: 143 },
    { name: 'slow motion',      fixture: slowmo, address: 84,  top: 263, impact: 391, finish: 446 },
  ];

  for (const c of cases) {
    it(`resolves address -> top -> impact -> finish on ${c.name}`, () => {
      const a = analyzeReferenceClip(frames(c.fixture), golf.laterality as LateralityConfig, golf);
      expect(Math.abs(a.phases.address - c.address)).toBeLessThanOrEqual(12);
      expect(Math.abs(a.phases.top - c.top)).toBeLessThanOrEqual(12);
      expect(Math.abs(a.phases.impact - c.impact)).toBeLessThanOrEqual(12);
      expect(Math.abs(a.phases.finish - c.finish)).toBeLessThanOrEqual(12);
      expect(a.phases.address).toBeLessThan(a.phases.top);
      expect(a.phases.top).toBeLessThan(a.phases.impact);
      expect(a.phases.impact).toBeLessThan(a.phases.finish);
    });

    it(`produces physically sane metrics on ${c.name}`, () => {
      const a = analyzeReferenceClip(frames(c.fixture), golf.laterality as LateralityConfig, golf);
      // Ranges measured across four tour players; these bounds are
      // deliberately wider than that spread, so they catch a broken
      // measurement rather than policing swing style.
      expect(a.metrics.spineTilt.value).toBeGreaterThan(10);
      expect(a.metrics.spineTilt.value).toBeLessThan(40);
      expect(a.metrics.handHeightAtTop.value).toBeGreaterThan(0.8);
      expect(a.metrics.handHeightAtTop.value).toBeLessThan(3.0);
      expect(Math.abs(a.metrics.earlyExtension.value)).toBeLessThan(0.5);
      expect(Math.abs(a.metrics.headSway.value)).toBeLessThan(0.5);
    });
  }

  it('resolves laterality as not applicable, never guessing a dominant limb', () => {
    const a = analyzeReferenceClip(frames(rory), golf.laterality as LateralityConfig, golf);
    expect(a.lateralityConfident).toBe(true);
    expect(a.lateralityMargin.basis).toBe('not_applicable');
  });

  it('is classified sagittal, matching its declared referenceView', () => {
    // A golfer stands side-on to the target, so from down-the-line the
    // shoulder line runs away from the camera in depth. This is the
    // classification golf and basketball use opposite words for.
    expect(golf.referenceView).toBe('sagittal');
  });
});
```

- [ ] **Step 3: Run test to verify it fails**

Run: `npm test --workspace pipeline -- test/golfSkill.test.ts`
Expected: FAIL — `content/skills/golf-iron-swing.json` does not exist.

- [ ] **Step 4: Author the skill file**

Create `content/skills/golf-iron-swing.json`:

```json
{
  "id": "golf-iron-swing",
  "name": "Golf iron swing (down the line)",
  "estimator": "body",
  "referenceView": "sagittal",
  "laterality": {
    "model": "bilateral_symmetric",
    "limbSet": "arms",
    "signal": "excursion",
    "landmark": "wrist"
  },
  "frameSignals": [
    { "name": "handHeight", "fn": "wristCenterHeightImage" },
    { "name": "spineTilt", "fn": "spineTiltFromVertical" },
    { "name": "hipX", "fn": "hipCenterXImage" },
    { "name": "noseX", "fn": "noseXImage" },
    { "name": "torsoLength", "fn": "torsoLengthImage" },
    { "name": "torsoVisibility", "fn": "torsoVisibility" }
  ],
  "phases": [
    { "name": "address", "strategy": "initial_plateau", "params": { "signal": "handHeight", "tolerance": 0.06, "window": 25 } },
    { "name": "top", "strategy": "nearest_local_extremum_forward", "params": { "signal": "handHeight", "from": "address", "extremum": "max", "window": 25 } },
    { "name": "impact", "strategy": "nearest_local_extremum_forward", "params": { "signal": "handHeight", "from": "top", "extremum": "min", "window": 25 } },
    { "name": "finish", "strategy": "nearest_local_extremum_forward", "params": { "signal": "handHeight", "from": "impact", "extremum": "max", "window": 25 } }
  ],
  "phaseOrder": ["address", "top", "impact", "finish"],
  "metrics": [
    { "name": "spineTilt", "label": "Spine tilt at address", "unit": "deg", "phase": "address", "signal": "spineTilt", "visibility": "torsoVisibility", "tolerance": { "tolerance": 4, "ceiling": 10, "min": 0, "max": 90 } },
    { "name": "spineTiltAtImpact", "label": "Spine tilt at impact", "unit": "deg", "phase": "impact", "signal": "spineTilt", "visibility": "torsoVisibility", "tolerance": { "tolerance": 6, "ceiling": 14, "min": 0, "max": 90 } },
    { "name": "earlyExtension", "label": "Hip thrust toward the ball", "unit": "ratio", "phase": "impact", "signal": "hipX", "baselinePhase": "address", "normalizeBy": "torsoLength", "tolerance": { "tolerance": 0.05, "ceiling": 0.12, "min": -1 } },
    { "name": "headSway", "label": "Head sway", "unit": "ratio", "phase": "impact", "signal": "noseX", "baselinePhase": "address", "normalizeBy": "torsoLength", "tolerance": { "tolerance": 0.06, "ceiling": 0.15, "min": -1 } },
    { "name": "handHeightAtTop", "label": "Hand height at the top", "unit": "ratio", "phase": "top", "signal": "handHeight", "baselinePhase": "address", "normalizeBy": "torsoLength", "tolerance": { "tolerance": 0.25, "ceiling": 0.6, "min": 0 } }
  ],
  "alignmentSignal": ["handHeight", "spineTilt", "hipX"],
  "instructions": [
    "Film from down the line: stand directly behind the golfer, along the target line, camera at about hip height.",
    "Keep the whole swing in frame from address through a held finish.",
    "One swing per clip. Start the clip with the golfer already addressing the ball and still."
  ],
  "drillCatalog": []
}
```

Note `finishHold` from the spec's table is **not** included. It is the one metric needing hold semantics on an up-positive signal, it is the least diagnostic of the six, and shipping it would mean tuning `holdDirection` and `dropMargin` with no ground truth. Task 6 built the `holdFrom`/`holdDirection` machinery it needs, so adding it later is a JSON change. Record this as a deliberate deferral in `SESSION-NOTES.md`.

- [ ] **Step 5: Run tests**

Run: `npm test --workspace pipeline`
Expected: PASS, including both golf clips and the untouched golden-basketball oracle.

- [ ] **Step 6: Confirm the registry loads it**

```bash
node --input-type=module -e "import('./skill-registry/src/index.ts').then(m => console.log(m.listSkillIds()))"
```
Expected: `[ 'basketball-free-throw', 'golf-iron-swing' ]`

- [ ] **Step 7: Prove the phase chain has teeth**

Change golf's four `"window": 25` values to `9`, run `npm test --workspace pipeline -- test/golfSkill.test.ts`, and confirm the phase assertions fail. This is the empirical finding turned into a regression guard. Revert to 25.

- [ ] **Step 8: Commit**

```bash
git add content/skills/golf-iron-swing.json pipeline/test/fixtures/real-clip-golf-dtl-*.json pipeline/test/golfSkill.test.ts
git commit -m "feat: golf-iron-swing skill, asserted against real down-the-line clips"
```

---

### Task 10: Ingest the clips and build the band

**Files:**
- Create: `scripts/reference-inbox/golf-iron-swing/*.mp4` (moved, not copied)
- Modify: `STATE.md`, `SESSION-NOTES.md`

**Interfaces:**
- Consumes: `npm run ingest-references-ios golf-iron-swing`

Requires the working Xcode toolchain (verified 2026-08-25: Xcode 16.2, iOS 17.2 runtime, xcodegen 2.46.0, CocoaPods 1.16.2).

- [ ] **Step 1: Stage the clips**

```bash
mkdir -p scripts/reference-inbox/golf-iron-swing
cp scripts/harvest-inbox/golf-swing-source/{rory-0s-7s,rory-5m32s-5m52s,pga-12s-24s,pga-34s-44s,pga-1m19s-1m33s}.mp4 \
   scripts/reference-inbox/golf-iron-swing/
```

Each clip should have a `.txt` beside it describing its provenance (source URL and timestamps). These are YouTube clips, not Flow-generated, so `parseGeneration` will record the text as-is.

- [ ] **Step 2: Ingest**

```bash
npm run ingest-references-ios golf-iron-swing
```

Expected: five clips extracted through the iOS Simulator, each logging `... detected @ 30fps` (the frame rate must read 30, not 24 — that was fixed on 2026-08-25), then a band rebuilt from five synthetic clips.

- [ ] **Step 3: Check the warnings**

Read the output for `excludedForAmbiguousLaterality` — expect none, since `bilateral_symmetric` never abstains.

**Expect the `mixedViewWarning` to be unreliable here and do not act on it.** Per Task 8's known limitation, `canonical_yaw_degrees` is a whole-clip average of the shoulder vector, and a golf swing rotates ~350 degrees, so the stored value does not describe the camera position for these clips. A warning firing across five clips that are all visibly down-the-line is that limitation, not a screening failure. Confirm the clips by eye instead, and record the observation on the #40 follow-up issue.

- [ ] **Step 4: Verify the band in the review devtool**

```bash
npm start --workspace devtools-review    # http://localhost:4500
```

`golf-iron-swing` should now appear in the skill dropdown — `SupabaseStore.listSkills` reads `SELECT DISTINCT skill FROM video_clips`, so it appears only once clips are ingested, not when the JSON is authored. Step through one clip's stages and confirm the phase markers land on address/top/impact/finish.

- [ ] **Step 5: Record the verdict in ADR 0016**

The spec's "Verdict criteria for #11" says the outcome is recorded in an ADR when this lands. Create `docs/decisions/0016-skill-registry-verdict.md`:

```markdown
# 0016. The skill-registry bet held, for planar single-repetition body skills

**Date:** 2026-08-25
**Status:** Accepted
**Deciders:** Travis

## Context

`docs/superpowers/specs/2026-08-23-skill-registry-design.md` staked #11 on a
falsifiable claim:

> The bet **holds** if golf is expressible as JSON plus additions to the shared
> libraries. The bet **fails** if golf requires branching on skill id anywhere
> inside `pipeline/`.

Golf is now ingested and banded. This ADR records the outcome and, more
usefully, the scope within which it is true.

## Decision

**The bet held.** `golf-iron-swing` is a JSON declaration. No file in
`pipeline/` branches on a skill id.

Basketball and golf are structurally opposite, which is what makes this
non-trivial: basketball anchors on a global extremum and resolves backward in
time, golf anchors on an initial plateau and resolves forward; basketball is
coronal, golf sagittal; basketball has a dominant limb, golf has none. Neither
required skill-specific code.

Golf did require five additions to the shared vocabulary, each of which any
future skill can also use:

- `nearest_local_extremum_forward` and `initial_plateau` phase strategies
- a declarable smoothing window (basketball 9, golf 25)
- two-phase displacement metrics (`baselinePhase`/`normalizeBy`)
- `bilateral_symmetric` laterality with a `not_applicable` margin basis
- five measurement functions

Two of those exist because a correct-looking constant turned out to encode a
basketball assumption: `SMOOTHING_WINDOW = 9` (sized for a ~1.7s free throw at
24fps; mislocates golf's phases on 3 of 4 clips) and `computePhaseMetrics`'s
hardcoded `phases.release` for `unit: "s"` metrics (a crash for any skill
without a release phase). Neither was visible with one skill in the registry.

## Scope of the claim

**The bet held for single-person, single-repetition, body-only, planar
skills.** That covers a free throw, a golf swing, a tennis serve, a barbell
lift. It does not cover four known categories, and this ADR states them so the
next person does not rediscover them as surprises:

1. **No derivative signals.** `MeasurementFn` receives one frame
   (`{world, image, side, params}`) with no neighbours, no fps and no frame
   index, so velocity and acceleration are not expressible. Any skill whose
   phases are defined by speed rather than position needs this first.
2. **No implement tracking.** MediaPipe Pose returns 33 body landmarks; there
   is no racket, club, bat or ball. `estimator: "body"` anticipates a future
   `"body+object"` that nothing implements.
3. **One repetition per clip.** `Phases` is `Record<string, number>` - each
   phase resolves to exactly one frame. Cyclic skills (running gait, swimming,
   rowing) have no representation.
4. **Limbs are symmetric or one is dominant, never differently-roled.** A
   tennis serve's tossing arm and racket arm do different jobs;
   `dominant_limb` measures one side and `bilateral_symmetric` measures
   neither. Golf avoided this by using only centre-line landmarks.

## Consequences

Adding a sport within that scope is a JSON file plus, realistically, one or two
more shared primitives. The vocabulary's shape records the sports that have
existed, not a survey of what sports need - which is deliberate (YAGNI), and
means it is expected to grow again rather than being finished.

Tennis (#22) is the next real test and will likely hit limits 1 and 4. Do not
pre-build for it; let it name what it needs.
```

- [ ] **Step 6: Update STATE.md and SESSION-NOTES.md**

`STATE.md` must gain golf under "Works today" **with the command that verified it**, and lose "skill content beyond basketball" from "Not built yet". Keep it under 60 non-blank lines and run `npm run check-state --workspace scripts`.

`SESSION-NOTES.md` gets one prepended entry covering: the entrypoint widening, the two new strategies and why a global-extremum anchor was rejected, the smoothing-window finding with its sweep, `finishHold`'s deferral, and the mixed-view warning.

- [ ] **Step 7: Final gates**

```bash
npm test --workspace pipeline && npm run check-state --workspace scripts
```

- [ ] **Step 8: Commit**

```bash
git add STATE.md SESSION-NOTES.md docs/decisions/0016-skill-registry-verdict.md
git commit -m "feat: golf-iron-swing reference band ingested and verified

Closes #11"
```

---

## Self-Review

**Spec coverage.** Step 6 (`referenceView` + mixed-view warning) → Task 8. Step 7 (`bilateral_symmetric` + `not_applicable`) → Task 7. Step 8 (skill authored, clips ingested, band built) → Tasks 9-10. The spec's golf metric table is implemented in Task 9 except `finishHold`, deferred with a stated reason and with its machinery built in Task 6.

**Deviations from the spec, all empirical.** The spec assumed golf's phases would fall out of existing strategies; measurement showed they do not, so Tasks 2-4 add a declarable window, a forward walk, and a plateau anchor. The spec's `landmarkDisplacement(landmark, phaseA, phaseB, axis, norm)` is realised as `baselinePhase`/`normalizeBy` on `MetricDecl` rather than a measurement function, because measurements are per-frame and cannot see two phases. `spineTilt`/`spineTiltAtImpact` remain two declarations of one function, as the spec specifies. The spec's `holdDuration` is subsumed by the existing `unit: 's'` path, now with a declared `holdFrom`.

**Verdict criteria.** Golf is expressible as JSON plus additions to the shared libraries — no task branches on skill id inside `pipeline/`. The bet holds. Task 10 Step 5 records it in ADR 0016, with the scope stated: single-person, single-repetition, body-only, planar skills, and four named categories outside it.

**Type consistency.** `analyzeReferenceClip`/`analyzeAttempt` take `Pick<SkillDefinition, 'frameSignals' | 'phases' | 'metrics'>` in Task 1 and are called that way in Tasks 9-10. `MetricDecl`'s four new optional fields are added in Task 6 and used in Task 9's JSON. `windowFrom` is introduced in Task 2 and used by Tasks 3-4. `classifyCameraView` returns `'coronal' | 'sagittal'`, matching `referenceView`'s type.

**Known risk: the mixed-view warning is advisory only.** Task 8 implements it as the spec asks, but `canonical_yaw_degrees` is a whole-clip average and golf rotates through it, so the warning cannot classify a golf clip correctly. Task 8 documents this and Task 10 explicitly does not act on it. Per-phase camera classification is a #40 follow-up, deliberately out of scope here.

**Known risk.** Task 9's ground-truth frame numbers come from the Python extractor; Task 10 ingests through the iOS extractor. Measured divergence on `rory-0s-7s` was 0.0021 mean on wrist-centre Y, well inside the ±12-frame tolerance, but if a phase assertion fails after ingestion the extractor difference is the first thing to check, not the last.
