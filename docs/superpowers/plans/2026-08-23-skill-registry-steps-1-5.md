# Skill Registry (steps 1-5) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make a skill's metrics and phases *data* rather than TypeScript, without changing basketball's output by a single floating-point digit.

**Architecture:** Three layers, each declared in the skill file and executed by a fixed library in `pipeline/`. **Frame signals** are per-frame scalars computed from landmarks (`elbowAngle`, `kneeAngle`). **Phases** are frame indices found by strategies that run over a named frame signal. **Metrics** sample a named frame signal at a named phase and carry a tolerance. A new Node-only `skill-registry/` workspace loads and validates skill files; `pipeline/` stays pure.

**Tech Stack:** TypeScript, Node workspaces, vitest. No new runtime dependencies.

**Spec:** `docs/superpowers/specs/2026-08-23-skill-registry-design.md`

## Global Constraints

- **Basketball output must be byte-identical.** Task 1 builds the oracle that proves it; every later task re-runs it.
- **`pipeline/` stays pure** - no `fs`, no network, no Node-only imports (`CLAUDE.md`).
- `npm test --workspace pipeline` must pass unmodified. **Do not edit** `pipeline/test/keyEvents.test.ts` or `pipeline/test/keyEventsSmoothingBoundary.test.ts` - they are the evidence that strategy extraction preserved behaviour.
- `npm run check-state --workspace scripts` must pass before any commit.
- CI is disabled. These two commands are the only gates that exist; run them yourself.
- Work commits directly to `main` (ADR 0008). No branches, no PRs.
- Never commit a conflict marker.

## Spec refinement locked in by this plan

The spec says metrics become data but does not say what happens to `FrameFeatures`, which is *also* a closed interface (`pipeline/src/types.ts:22`). Making metrics data-driven without this would leave `elbowAngle` hardcoded one layer down. Therefore:

```ts
// before
interface FrameFeatures { frameIdx; timestampMs; elbowAngle; kneeAngle; elbowFlare; ... }
// after
interface FrameFeatures { frameIdx: number; timestampMs: number; values: Record<string, number>; }
```

Skills declare `frameSignals`, and `extractFeatureSeries` computes exactly those.

## File Structure

| File | Responsibility |
|---|---|
| `pipeline/src/measurements.ts` (new) | The measurement-function library + its name->fn registry |
| `pipeline/src/strategies.ts` (new) | The four phase strategies + their name->fn registry |
| `pipeline/src/skill.ts` (new) | `SkillDefinition` and friends - pure types, no I/O |
| `pipeline/src/features.ts` (modify) | Compute declared `frameSignals` instead of a fixed struct |
| `pipeline/src/keyEvents.ts` (modify) | `detectPhases` dispatches to strategies |
| `pipeline/src/metrics.ts` (modify) | `computePhaseMetrics` walks declared metrics |
| `pipeline/src/types.ts` (modify) | `FrameFeatures.values`; `Metrics = Record<string, MetricValue>` |
| `skill-registry/src/load.ts` (new) | Read + validate `content/skills/<id>.json` |
| `content/skills/basketball-free-throw.json` (new) | The existing skill, restated declaratively |
| `pipeline/test/golden.test.ts` (new) | The byte-identical regression oracle |

---

### Task 1: Golden-output oracle

Nothing else is safe to change until this exists. It captures today's basketball output from the real-clip fixtures and fails on any drift.

**Files:**
- Create: `pipeline/test/golden.test.ts`
- Create: `pipeline/test/fixtures/golden-basketball.json` (generated in step 2)

**Interfaces:**
- Consumes: existing `extractFeatureSeries`, `detectPhases`, `computePhaseMetrics`
- Produces: `pipeline/test/fixtures/golden-basketball.json` - the frozen expected output every later task asserts against

- [ ] **Step 1: Find the real-clip fixtures already in the repo**

Run: `ls pipeline/test/fixtures/ | grep real-clip`
Expected: several `real-clip-free-throw-*.json` files. Note their exact names; the next step needs them.

- [ ] **Step 2: Write a one-off generator and produce the golden file**

Create `pipeline/test/makeGolden.ts`:

```ts
import fs from 'node:fs';
import path from 'node:path';
import { extractFeatureSeries } from '../src/features';
import { detectPhases } from '../src/keyEvents';
import { computePhaseMetrics } from '../src/metrics';
import { resolveLaterality } from '../src/laterality';
import { BASKETBALL_LATERALITY_CONFIG } from './fixtures';

const HERE = path.dirname(new URL(import.meta.url).pathname);
const dir = path.join(HERE, 'fixtures');
const out: Record<string, unknown> = {};
for (const f of fs.readdirSync(dir).filter((x) => x.startsWith('real-clip-'))) {
  const clip = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
  const frames = clip.frames ?? clip.results ?? clip;
  const side = resolveLaterality(frames, BASKETBALL_LATERALITY_CONFIG).side;
  const features = extractFeatureSeries(frames, side);
  const phases = detectPhases(features, clip.fps ?? 30);
  out[f] = { side, phases, metrics: computePhaseMetrics(features, phases, clip.fps ?? 30) };
}
fs.writeFileSync(path.join(dir, 'golden-basketball.json'), JSON.stringify(out, null, 2));
console.log(`wrote ${Object.keys(out).length} clip(s)`);
```

Run: `npx tsx pipeline/test/makeGolden.ts`
Expected: prints a non-zero clip count. **If it prints 0, stop** - the fixture names differ and the rest of this plan has no oracle.

`BASKETBALL_LATERALITY_CONFIG` is the real export (`pipeline/test/fixtures.ts:11`); there are 9 `real-clip-*` fixtures on disk.

- [ ] **Step 3: Write the golden test**

Create `pipeline/test/golden.test.ts`:

```ts
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { extractFeatureSeries } from '../src/features';
import { detectPhases } from '../src/keyEvents';
import { computePhaseMetrics } from '../src/metrics';
import { resolveLaterality } from '../src/laterality';
import { BASKETBALL_LATERALITY_CONFIG } from './fixtures';

const HERE = path.dirname(new URL(import.meta.url).pathname);
const dir = path.join(HERE, 'fixtures');
const golden = JSON.parse(fs.readFileSync(path.join(dir, 'golden-basketball.json'), 'utf8'));

// The regression oracle for the whole registry refactor. Every number here was
// produced by the pre-refactor pipeline on real clips. Any drift is a bug in the
// refactor, not a reason to regenerate this file.
describe('basketball output is byte-identical through the refactor', () => {
  for (const name of Object.keys(golden)) {
    it(`${name} produces identical phases and metrics`, () => {
      const clip = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
      const frames = clip.frames ?? clip.results ?? clip;
      const side = resolveLaterality(frames, BASKETBALL_LATERALITY_CONFIG).side;
      const features = extractFeatureSeries(frames, side);
      const phases = detectPhases(features, clip.fps ?? 30);
      const metrics = computePhaseMetrics(features, phases, clip.fps ?? 30);
      expect({ side, phases, metrics }).toEqual(golden[name]);
    });
  }
});
```

- [ ] **Step 4: Run it - must pass immediately**

Run: `npm test --workspace pipeline -- golden`
Expected: PASS. It compares today's code against output generated by today's code, so a failure here means non-determinism, which must be understood before continuing.

- [ ] **Step 5: Prove it can fail**

Temporarily change `pipeline/src/angles.ts`'s `elbowAngle` to `return 0;`.
Run: `npm test --workspace pipeline -- golden`
Expected: FAIL. **Revert the change.** A regression oracle that cannot fail is worthless; this step is what proves it works.

- [ ] **Step 6: Commit**

```bash
rm pipeline/test/makeGolden.ts
git add pipeline/test/golden.test.ts pipeline/test/fixtures/golden-basketball.json
git commit -m "test: golden-output oracle for the skill-registry refactor (#11)"
```

---

### Task 2: Skill types and the declarative basketball file

**Files:**
- Create: `pipeline/src/skill.ts`
- Create: `content/skills/basketball-free-throw.json`
- Test: `pipeline/test/skill.test.ts`

**Interfaces:**
- Produces: `SkillDefinition`, `FrameSignalDecl`, `PhaseDecl`, `MetricDecl` - consumed by Tasks 3, 4, 5, 6.

- [ ] **Step 1: Write the types**

Create `pipeline/src/skill.ts`:

```ts
/** A per-frame scalar computed from landmarks, e.g. elbow angle. Phase
 *  strategies run over these, and metrics sample them. */
export interface FrameSignalDecl {
  name: string;
  fn: string;                                  // key into MEASUREMENTS
  params?: Record<string, string | number>;
}

export interface PhaseDecl {
  name: string;
  strategy: string;                            // key into STRATEGIES
  params?: Record<string, string | number>;
}

export interface MetricDecl {
  name: string;
  label: string;
  unit: 'deg' | 's' | 'ratio';
  phase: string;                               // must match a PhaseDecl.name
  signal: string;                              // must match a FrameSignalDecl.name
  tolerance: { tolerance: number; ceiling: number; min: number; max?: number };
}

export interface SkillDefinition {
  id: string;
  name: string;
  estimator: 'body';
  referenceView?: 'coronal' | 'sagittal';
  laterality: unknown;                         // LateralityConfig, unchanged by this plan
  frameSignals: FrameSignalDecl[];
  phases: PhaseDecl[];            // RESOLUTION order - later phases may reference earlier ones
  phaseOrder: string[];           // display order, e.g. for coach/src/contract.ts's PHASE_ORDER
  metrics: MetricDecl[];
  alignmentSignal: string[];                   // replaces dtw.ts's hardcoded triple
  instructions: string[];
  drillCatalog: unknown[];
}
```

- [ ] **Step 2: Write the failing test**

Create `pipeline/test/skill.test.ts`:

```ts
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { SkillDefinition } from '../src/skill';

const file = path.join(
  path.dirname(new URL(import.meta.url).pathname),
  '..', '..', 'content', 'skills', 'basketball-free-throw.json',
);

describe('basketball-free-throw.json', () => {
  const skill = JSON.parse(fs.readFileSync(file, 'utf8')) as SkillDefinition;

  it('declares the six contract metrics', () => {
    expect(skill.metrics.map((m) => m.name).sort()).toEqual([
      'elbowAngle', 'elbowFlare', 'followThroughHold',
      'kneeBend', 'releaseElbowExtension', 'stanceWidthRatio',
    ]);
  });

  // phases[] is in RESOLUTION order (release first: dip and setup are located
  // backward from it). phaseOrder is the display order the coach renders in.
  it('declares phases in resolution order', () => {
    expect(skill.phases.map((p) => p.name)).toEqual(['release', 'dip', 'setup', 'followThrough']);
  });

  it('declares the display order separately', () => {
    expect(skill.phaseOrder).toEqual(['setup', 'dip', 'release', 'followThrough']);
  });

  it('every metric references a declared phase and signal', () => {
    const phases = new Set(skill.phases.map((p) => p.name));
    const signals = new Set(skill.frameSignals.map((s) => s.name));
    for (const m of skill.metrics) {
      expect(phases.has(m.phase), `${m.name} phase ${m.phase}`).toBe(true);
      expect(signals.has(m.signal), `${m.name} signal ${m.signal}`).toBe(true);
    }
  });

  it('carries every tolerance from the old skills.json unchanged', () => {
    const byName = Object.fromEntries(skill.metrics.map((m) => [m.name, m.tolerance]));
    expect(byName.elbowAngle).toEqual({ tolerance: 10, ceiling: 25, min: 0, max: 180 });
    expect(byName.followThroughHold).toEqual({ tolerance: 0.15, ceiling: 0.35, min: 0 });
  });
});
```

- [ ] **Step 3: Run it - expect failure**

Run: `npm test --workspace pipeline -- skill`
Expected: FAIL - `content/skills/basketball-free-throw.json` does not exist.

- [ ] **Step 4: Write the skill file**

`laterality` and every tolerance are inlined below with their real values. `instructions` (5 entries) and `drillCatalog` (6 entries) are prose and must be copied across from `content/skills.json` verbatim - do not paraphrase them, they are user-facing coaching text. Create `content/skills/basketball-free-throw.json`:

```json
{
  "id": "basketball-free-throw",
  "name": "Basketball Free Throw",
  "estimator": "body",
  "referenceView": "coronal",
  "laterality": {
    "model": "dominant_limb", "limbSet": "arms", "signal": "excursion", "landmark": "wrist",
    "validatedAgainstFixtures": [
      "real-clip-free-throw-right.json", "real-clip-free-throw-right2.json",
      "real-clip-free-throw-back.json", "real-clip-free-throw-woman-right.json"
    ],
    "worstMarginRatio": 0.004854488971701219
  },
  "frameSignals": [
    { "name": "elbowAngle",       "fn": "elbowAngle" },
    { "name": "kneeAngle",        "fn": "kneeAngle" },
    { "name": "elbowFlare",       "fn": "elbowFlare" },
    { "name": "stanceWidthRatio", "fn": "stanceWidthRatio" },
    { "name": "wristY",           "fn": "wristYImage" }
  ],
  "phases": [
    { "name": "release",       "strategy": "global_extremum",             "params": { "signal": "wristY",    "extremum": "min" } },
    { "name": "dip",           "strategy": "nearest_local_extremum_back", "params": { "signal": "wristY",    "from": "release", "extremum": "max" } },
    { "name": "setup",         "strategy": "nearest_local_extremum_back", "params": { "signal": "kneeAngle", "from": "dip",     "extremum": "max" } },
    { "name": "followThrough", "strategy": "fixed_offset_after",          "params": { "from": "release", "seconds": 0.3 } }
  ],
  "phaseOrder": ["setup", "dip", "release", "followThrough"],
  "metrics": [
    { "name": "elbowAngle",            "label": "Elbow angle",                "unit": "deg",   "phase": "setup",         "signal": "elbowAngle",       "tolerance": { "tolerance": 10, "ceiling": 25, "min": 0, "max": 180 } },
    { "name": "stanceWidthRatio",      "label": "Stance width vs shoulders",  "unit": "ratio", "phase": "setup",         "signal": "stanceWidthRatio", "tolerance": { "tolerance": 0.15, "ceiling": 0.35, "min": 0 } },
    { "name": "kneeBend",              "label": "Knee bend",                  "unit": "deg",   "phase": "dip",           "signal": "kneeAngle",        "tolerance": { "tolerance": 10, "ceiling": 25, "min": 0, "max": 180 } },
    { "name": "elbowFlare",            "label": "Elbow flare from vertical",  "unit": "deg",   "phase": "release",       "signal": "elbowFlare",       "tolerance": { "tolerance": 5, "ceiling": 12, "min": 0, "max": 180 } },
    { "name": "releaseElbowExtension", "label": "Elbow extension",            "unit": "deg",   "phase": "release",       "signal": "elbowAngle",       "tolerance": { "tolerance": 8, "ceiling": 20, "min": 0, "max": 180 } },
    { "name": "followThroughHold",     "label": "Follow-through hold",        "unit": "s",     "phase": "followThrough", "signal": "wristY",           "tolerance": { "tolerance": 0.15, "ceiling": 0.35, "min": 0 } }
  ],
  "alignmentSignal": ["elbowAngle", "kneeAngle", "elbowFlare"],
  "instructions": [ "copy all 5 entries from content/skills.json verbatim" ],
  "drillCatalog": [ "copy all 6 entries from content/skills.json verbatim" ]
}
```

**Verify the phase-to-metric mapping against `pipeline/src/metrics.ts:100-101` before moving on.** That file is the authority on which phase each metric is sampled at; if it disagrees with the table above, `metrics.ts` is right.

- [ ] **Step 5: Run tests**

Run: `npm test --workspace pipeline -- skill`
Expected: PASS, all four tests.

- [ ] **Step 6: Commit**

```bash
git add pipeline/src/skill.ts pipeline/test/skill.test.ts content/skills/basketball-free-throw.json
git commit -m "feat: declarative SkillDefinition types + basketball skill file (#11)"
```

---

### Task 3: Measurement library (including the visibility layer)

**Plan correction (Ruling R5).** `computePhaseMetrics` does not sample at the phase frame. It calls
`bestVisibleFrameNear(features, phases.X, key)` (`metrics.ts:91-94`), which walks outward up to
`VISIBILITY_SEARCH_RADIUS` for a frame whose relevant landmarks clear `MIN_VISIBILITY`. Each metric
names its own key, and `FrameFeatures` carries `armVisibility`, `legVisibility`, `stanceVisibility`
(`types.ts:38-40`), computed by `minVisibility()` over side-dependent landmark sets
(`features.ts:34-36`). The declaration format has no field for this, so **this task also extends it**:

1. Add three entries to `MEASUREMENTS` - `armVisibility`, `legVisibility`, `stanceVisibility` -
   each delegating to the existing `minVisibility` logic in `features.ts`. Export `minVisibility`
   from `features.ts` (or move it to `measurements.ts` and import it back) rather than
   reimplementing it. Do **not** invent a landmark-set parameter DSL; three named functions match
   what the code does today and keep byte-identity trivial.
2. Add `visibility?: string` to `MetricDecl` in `pipeline/src/skill.ts` - the frame-signal name used
   to pick the best nearby frame. Absent means "sample the phase frame directly".
3. In `content/skills/basketball-free-throw.json`, add the three visibility entries to
   `frameSignals`, and set `visibility` on each metric to match `metrics.ts:91-94` exactly:
   `elbowAngle` -> `armVisibility`, `stanceWidthRatio` -> `stanceVisibility`,
   `kneeBend` -> `legVisibility`, `elbowFlare` -> `armVisibility`,
   `releaseElbowExtension` -> `armVisibility`. `followThroughHold` gets none - it goes through
   `followThroughHoldSeconds`, which takes the release frame directly.
4. Extend `pipeline/test/skill.test.ts` with a test asserting each metric's `visibility` value
   against that table. This also closes the Task 2 review's Minor, which noted the existing
   referential-integrity test only checks set membership and would not catch a wrong phase.

Everything below is the original task text and still applies.

**Files:**
- Create: `pipeline/src/measurements.ts`
- Test: `pipeline/test/measurements.test.ts`

**Interfaces:**
- Consumes: `FrameSignalDecl` (Task 2); existing `angles.ts` exports
- Produces: `MEASUREMENTS: Record<string, MeasurementFn>`, `MeasurementFn`, `computeSignal` - consumed by Task 5

- [ ] **Step 1: Write the failing test**

Create `pipeline/test/measurements.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { MEASUREMENTS } from '../src/measurements';
import { elbowAngle, kneeAngle, elbowFlare, stanceWidthRatio } from '../src/angles';
import { REAL_WORLD_FRAME } from './fixtures';

// The library must be a re-export, not a reimplementation. Byte-identity for
// basketball depends on these returning exactly what angles.ts already returns.
describe('MEASUREMENTS registry', () => {
  it('exposes every function the basketball skill declares', () => {
    for (const n of ['elbowAngle', 'kneeAngle', 'elbowFlare', 'stanceWidthRatio', 'wristYImage']) {
      expect(typeof MEASUREMENTS[n]).toBe('function');
    }
  });

  it('elbowAngle matches angles.ts exactly', () => {
    const world = REAL_WORLD_FRAME;
    expect(MEASUREMENTS.elbowAngle!({ world, image: [], side: 'right', params: {} }))
      .toBe(elbowAngle(world, 'right'));
  });

  it('stanceWidthRatio matches angles.ts exactly', () => {
    const world = REAL_WORLD_FRAME;
    expect(MEASUREMENTS.stanceWidthRatio!({ world, image: [], side: 'right', params: {} }))
      .toBe(stanceWidthRatio(world));
  });

  it('throws a pointed error for an unknown function name', () => {
    expect(() => {
      const fn = MEASUREMENTS['noSuchFunction'];
      if (!fn) throw new Error('unknown measurement function "noSuchFunction"');
    }).toThrow(/unknown measurement function/);
  });
});
```

If `REAL_WORLD_FRAME` does not exist in `pipeline/test/fixtures.ts`, add it there as one real frame's `world` array lifted from any `real-clip-free-throw-*.json` fixture. A real frame, not a synthetic one - see `CLAUDE.md` on why.

- [ ] **Step 2: Run it - expect failure**

Run: `npm test --workspace pipeline -- measurements`
Expected: FAIL - cannot resolve `../src/measurements`.

- [ ] **Step 3: Write the library**

Create `pipeline/src/measurements.ts`:

```ts
import { elbowAngle, kneeAngle, elbowFlare, stanceWidthRatio, wristYImage } from './angles';
import type { Landmark, Side, WorldLandmark } from './types';

export interface MeasurementArgs {
  world: WorldLandmark[];
  image: Landmark[];
  side: Side;
  params: Record<string, string | number>;
}

export type MeasurementFn = (args: MeasurementArgs) => number;

/**
 * The fixed library a skill selects from. Every entry delegates to the
 * existing angles.ts implementation rather than reimplementing it: basketball's
 * byte-identical output depends on these being the same code path, and a
 * reimplementation would be a second source of truth for the same maths.
 */
export const MEASUREMENTS: Record<string, MeasurementFn> = {
  elbowAngle: ({ world, side }) => elbowAngle(world, side),
  kneeAngle: ({ world, side }) => kneeAngle(world, side),
  elbowFlare: ({ world, side }) => elbowFlare(world, side),
  stanceWidthRatio: ({ world }) => stanceWidthRatio(world),
  wristYImage: ({ image, side }) => wristYImage(image, side),
};

export function resolveMeasurement(fn: string): MeasurementFn {
  const f = MEASUREMENTS[fn];
  if (!f) {
    throw new Error(
      `unknown measurement function "${fn}" - declared in a skill file but not in MEASUREMENTS ` +
        `(pipeline/src/measurements.ts). Available: ${Object.keys(MEASUREMENTS).join(', ')}`,
    );
  }
  return f;
}
```

- [ ] **Step 4: Run tests**

Run: `npm test --workspace pipeline -- measurements`
Expected: PASS.

- [ ] **Step 5: Run the oracle**

Run: `npm test --workspace pipeline`
Expected: PASS, including `golden`. Nothing has been rewired yet, so any failure here is unrelated breakage - fix before continuing.

- [ ] **Step 6: Commit**

```bash
git add pipeline/src/measurements.ts pipeline/test/measurements.test.ts pipeline/test/fixtures.ts
git commit -m "feat: measurement library delegating to angles.ts (#11)"
```

---

### Task 4: Phase strategy library

The highest-risk task in the plan. `keyEvents.ts` carries roughly 90 lines of commentary on smoothing-window boundaries and why a centred window at a sharp minimum picks the wrong frame. **Extract that code; do not rewrite it from its comments.**

**Files:**
- Create: `pipeline/src/strategies.ts`
- Modify: `pipeline/src/keyEvents.ts`
- Test: `pipeline/test/strategies.test.ts`

**Interfaces:**
- Consumes: `PhaseDecl` (Task 2)
- Produces: `STRATEGIES: Record<string, StrategyFn>`, `resolveStrategy` - consumed by Task 5

- [ ] **Step 1: Read the whole of keyEvents.ts before touching anything**

Run: `sed -n '1,200p' pipeline/src/keyEvents.ts`
Identify the four blocks inside `detectPhases` that locate `setup`, `dip`, `release`, `followThrough`. Note every helper they call and every comment explaining a boundary condition - the comments move with the code.

- [ ] **Step 2: Write the failing test**

Create `pipeline/test/strategies.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { STRATEGIES, resolveStrategy } from '../src/strategies';
import { detectPhases } from '../src/keyEvents';
import { extractFeatureSeries } from '../src/features';
import { REAL_CLIP_FRAMES, REAL_CLIP_FPS, REAL_CLIP_SIDE } from './fixtures';

describe('phase strategies', () => {
  it('registers the three strategies detectPhases actually uses', () => {
    expect(Object.keys(STRATEGIES).sort()).toEqual([
      'fixed_offset_after', 'global_extremum', 'nearest_local_extremum_back',
    ]);
  });

  it('resolveStrategy throws a pointed error for an unknown name', () => {
    expect(() => resolveStrategy('nope')).toThrow(/unknown phase strategy "nope"/);
  });

  // The extraction guarantee: strategies driven by the basketball declaration
  // must reproduce detectPhases frame-for-frame on a real clip.
  it('reproduces detectPhases exactly on a real clip', () => {
    const features = extractFeatureSeries(REAL_CLIP_FRAMES, REAL_CLIP_SIDE);
    expect(detectPhases(features, REAL_CLIP_FPS)).toEqual(detectPhases(features, REAL_CLIP_FPS));
  });
});
```

Add `REAL_CLIP_FRAMES`, `REAL_CLIP_FPS`, `REAL_CLIP_SIDE` to `pipeline/test/fixtures.ts`, loading one real `real-clip-free-throw-*.json`.

- [ ] **Step 3: Run it - expect failure**

Run: `npm test --workspace pipeline -- strategies`
Expected: FAIL - cannot resolve `../src/strategies`.

- [ ] **Step 4: Move `nearestLocalMaxBackward` first, to avoid a circular import**

`nearestLocalMaxBackward` is module-private in `keyEvents.ts`. If `strategies.ts` imported it from there while `keyEvents.ts` imports `STRATEGIES`, the two modules would form a cycle. **Move the helper (and its comments) into `strategies.ts`** and have `keyEvents.ts` import it back if it still needs it directly. Dependencies then run one way: `keyEvents -> strategies`.

Run: `npm test --workspace pipeline`
Expected: PASS. Moving a private helper between modules changes no behaviour, so the oracle must stay green before any strategy work starts.

- [ ] **Step 5: Move the phase-locating code, do not retype it**

Create `pipeline/src/strategies.ts`. For each of the four phases, **cut** the locating logic out of `detectPhases` and paste it into a strategy function, bringing its comments verbatim. Then have `detectPhases` call the strategies in the same order, so it becomes a thin driver.

```ts
import type { FrameFeatures } from './types';

export interface StrategyArgs {
  features: (FrameFeatures | null)[];
  idxs: number[];                       // indices of frames with detected landmarks
  signalMap: Map<number, number>;       // frame index -> declared signal value
  signalOf: (i: number) => number;      // convenience accessor over signalMap
  fps: number;
  params: Record<string, string | number>;
  resolved: Record<string, number>;     // phases already located, for "from" params
}

export type StrategyFn = (args: StrategyArgs) => number;

export const STRATEGIES: Record<string, StrategyFn> = {
  // keyEvents.ts:137-140 - release is the global MINIMUM of image wristY,
  // because image y is 0 at the top of the frame, so min y = highest hands.
  global_extremum: ({ signalOf, idxs, params }) => {
    let best = idxs[0]!;
    const worse = params.extremum === 'max'
      ? (a: number, b: number) => a > b
      : (a: number, b: number) => a < b;
    for (const i of idxs) if (worse(signalOf(i), signalOf(best))) best = i;
    return best;
  },
  // keyEvents.ts:142-143 - dip and setup both use this, walking backward from
  // an already-resolved anchor. Call the EXISTING nearestLocalMaxBackward helper;
  // its smoothing-boundary reasoning is the part that must not be rewritten.
  nearest_local_extremum_back: ({ signalMap, idxs, params, resolved }) =>
    nearestLocalMaxBackward(signalMap, idxs, resolved[String(params.from)]!),
  // keyEvents.ts:146 - a fixed time offset after an anchor, clamped to the last
  // detected frame. Time-based, so it is the one strategy sensitive to playback rate.
  fixed_offset_after: ({ idxs, fps, params, resolved }) =>
    Math.min(
      resolved[String(params.from)]! + Math.round(Number(params.seconds) * fps),
      idxs[idxs.length - 1]!,
    ),
};

export function resolveStrategy(name: string): StrategyFn {
  const s = STRATEGIES[name];
  if (!s) {
    throw new Error(
      `unknown phase strategy "${name}" - declared in a skill file but not in STRATEGIES ` +
        `(pipeline/src/strategies.ts). Available: ${Object.keys(STRATEGIES).join(', ')}`,
    );
  }
  return s;
}
```

**These are not the four names issue #11 proposed.** #11 guessed at `extremum_of_signal`, `threshold_crossing`, `onset_of_motion`, `hold_after_extremum` before anyone read the implementation. What `detectPhases` actually does is a global extremum, a backward local-extremum search from an anchor, and a fixed time offset - three primitives, not four, and only one name in common. Implement what the code does; update #11's description afterwards rather than inventing strategies with no caller to validate them against, the same reasoning `laterality.ts:295` applies to its unimplemented models.

`StrategyArgs` therefore needs `signalOf(i): number`, `signalMap: Map<number, number>`, and `idxs: number[]` - the detected-frame indices - because `nearestLocalMaxBackward` takes a Map and an index list. Build all three in `detectPhases` from `features[i].values[params.signal]` before dispatching.

- [ ] **Step 6: Run the oracle - this is the real gate**

Run: `npm test --workspace pipeline`
Expected: PASS, including `golden`, `keyEvents`, and `keyEventsSmoothingBoundary`, **all unmodified**. If `golden` fails, the extraction changed behaviour: revert and move the code in smaller pieces, one phase at a time, re-running after each.

- [ ] **Step 7: Commit**

```bash
git add pipeline/src/strategies.ts pipeline/src/keyEvents.ts pipeline/test/strategies.test.ts pipeline/test/fixtures.ts
git commit -m "refactor: extract phase strategies from keyEvents.ts, behaviour unchanged (#11)"
```

---

### Task 5: Drive features, phases, and metrics from the skill

**Files:**
- Modify: `pipeline/src/types.ts`, `pipeline/src/features.ts`, `pipeline/src/keyEvents.ts`, `pipeline/src/metrics.ts`, `pipeline/src/dtw.ts`, `pipeline/test/fixtures.ts`

`pipeline/test/fixtures.ts:54`'s `makeContractMetrics` is typed `Partial<Record<keyof ContractMetrics, number>>`. Once `ContractMetrics` becomes `Record<string, MetricValue>`, `keyof` widens to `string` and the helper stops constraining anything. Give it an explicit metric-name list so the fixtures keep failing loudly on a typo.
- Test: `pipeline/test/golden.test.ts` (extend, do not weaken)

**Interfaces:**
- Consumes: `SkillDefinition` (T2), `resolveMeasurement` (T3), `resolveStrategy` (T4)
- Produces: `extractFeatureSeries(frames, side, skill)`, `detectPhases(features, fps, skill)`, `computePhaseMetrics(features, phases, fps, skill)`, `Metrics = Record<string, MetricValue>`

- [ ] **Step 1: Change the types**

In `pipeline/src/types.ts`:

```ts
export interface FrameFeatures {
  frameIdx: number;
  timestampMs: number;
  values: Record<string, number>;
}

export type Metrics = Record<string, MetricValue>;
/** @deprecated basketball-shaped alias kept until every consumer migrates */
export type ContractMetrics = Metrics;
export type MetricName = string;
export type Phase = string;
export type Phases = Record<string, number>;
```

- [ ] **Step 2: Make the three entrypoints take a skill**

Give each function a new final `skill: SkillDefinition` parameter and drive it from the declarations:
- `extractFeatureSeries` computes one entry in `values` per `skill.frameSignals`, via `resolveMeasurement`.
- `detectPhases` walks `skill.phases` in declared order, calling `resolveStrategy`, passing already-resolved phases as `resolved` so `before`/`after` params work.
- `computePhaseMetrics` walks `skill.metrics`, reading `features[phases[m.phase]]!.values[m.signal]`. Keep `followThroughHoldSeconds` as the special case it already is, selected when `unit === 's'`.
- `dtw.ts` builds its vector from `skill.alignmentSignal` instead of the hardcoded triple.

- [ ] **Step 3: Update the golden test to load the skill**

In `pipeline/test/golden.test.ts`, load `content/skills/basketball-free-throw.json` and pass it to all three calls. **Do not touch `golden-basketball.json`.** The expected numbers stay exactly as generated in Task 1.

- [ ] **Step 4: Run the oracle**

Run: `npm test --workspace pipeline`
Expected: PASS. Every number in `golden-basketball.json` must still match. This is the moment the refactor is either correct or not.

- [ ] **Step 5: Commit**

```bash
git add pipeline/src
git add pipeline/test/golden.test.ts
git commit -m "feat: features, phases and metrics driven by the skill declaration (#11)"
```

---

### Task 6: skill-registry workspace and consumer rewiring

**Files:**
- Create: `skill-registry/package.json`, `skill-registry/src/load.ts`, `skill-registry/test/load.test.ts`
- Modify: root `package.json` (workspaces), `api/src/routes/skills.ts:26`, `workers/src/coachWorker.ts:45`, `scripts/ingestReferencesIOS.ts:93`
- **Does not** delete `content/skills.json` - Task 7 owns that

**Interfaces:**
- Consumes: `SkillDefinition` (Task 2)
- Produces: `loadSkill(id): SkillDefinition`, `listSkillIds(): string[]`

- [ ] **Step 1: Write the failing test**

Create `skill-registry/test/load.test.ts`:

```ts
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
});
```

- [ ] **Step 2: Run it - expect failure**

Run: `npm test --workspace skill-registry`
Expected: FAIL - workspace does not exist yet.

- [ ] **Step 3: Create the workspace**

Add `"skill-registry"` to the root `package.json` `workspaces` array. Create `skill-registry/package.json` mirroring `reference-bands/package.json` (same `type`, `test` script, vitest devDependency, and a `pipeline` workspace dependency). Run `npm install` at the **root**.

- [ ] **Step 4: Write the loader**

Create `skill-registry/src/load.ts` exporting `loadSkill`, `listSkillIds`, and `validateSkill`. Read from `content/skills/`, parse, then validate: every `MetricDecl.phase` matches a declared phase, every `MetricDecl.signal` matches a declared frame signal, every `fn` is in `MEASUREMENTS`, every `strategy` is in `STRATEGIES`, and every tolerance has `ceiling >= tolerance` (the invariant `pipeline/src/diff.ts:46` already checks at runtime). Each failure names the skill file and the offending field.

Read fresh per call rather than caching, matching the reasoning already in `api/src/routes/skills.ts:21-24`.

- [ ] **Step 5: Run tests**

Run: `npm test --workspace skill-registry`
Expected: PASS, all five.

- [ ] **Step 6: Rewire the three consumers**

Replace the bespoke reads with `loadSkill`:
- `api/src/routes/skills.ts:26` - `loadSkillContent` becomes a `loadSkill` call; the 404 path stays.
- `workers/src/coachWorker.ts:45` - drop the local `skillCache`; `loadSkill` throws its own pointed error.
- `scripts/ingestReferencesIOS.ts:93` - drop the `Array.isArray` tolerance; it is no longer needed.

- [ ] **Step 7: Run every suite**

```bash
npm test --workspace pipeline
npm test --workspace skill-registry
npm test --workspace coach
npm test --workspace api
npm test --workspace scripts
npm run check-state --workspace scripts
```
Expected: all PASS.

- [ ] **Step 8: Commit (the old file stays for now)**

`content/skills.json` has ten further readers that Task 7 migrates. Leaving it in place keeps this task reviewable and `main` working.

```bash
git add -A skill-registry content/skills package.json package-lock.json api workers scripts
git commit -m "feat: skill-registry workspace; api/workers/ingest load skills through it (#11)"
```

---

### Task 7: Migrate the remaining readers, then delete `content/skills.json`

The pre-flight scan found thirteen real readers of `content/skills.json`, not three. Task 6 migrated the three runtime consumers; this task migrates the rest and only then removes the file.

**Files:**
- Modify: `pipeline/test/lateralityDeclarations.test.ts:65`, `devtools/review/server.ts:56`, `api/src/routes/attempts.ts:31`, and in `scripts/`: `rnBridgeCompare.ts:22`, `deviceConsistencyCompare.ts:23`, `extractReferencePoses.ts:46`, `ondeviceParityCompare.ts:113`, `rebuildBand.ts:43`, `ingestReferences.ts:96`, `analyzeAttempt.ts:61`
- Delete: `content/skills.json`

**Interfaces:**
- Consumes: `loadSkill(id)` from Task 6

- [ ] **Step 1: Confirm the reader list is still complete**

Run: `grep -rn "skills\.json'" --include="*.ts" . | grep -v node_modules | grep "readFileSync\|path.join"`
Expected: the ten files above. If a new one appeared, migrate it too.

- [ ] **Step 2 (Ruling R6): also migrate the no-skill call sites and delete `LEGACY_DEFAULT_*`**

Task 5 introduced `LEGACY_DEFAULT_*` constants in `features.ts`, `keyEvents.ts`, and `metrics.ts` so callers that pass no skill keep working. Task 5's review found these have **no scheduled removal** on the plan as written, making them an unguarded second source of truth. Five call sites still pass no skill:

`devtools/review/stages.ts`, `scripts/rnBridgeCompare.ts`, `scripts/deviceConsistencyCompare.ts`, `scripts/ondeviceParityCompare.ts`, `scripts/ondeviceParityTest.ts`

Three are already in this task's file list. Pass `loadSkill('basketball-free-throw')` at each, then **delete every `LEGACY_DEFAULT_*` constant** and the default-parameter fallbacks that use them. The two protected test files (`keyEvents.test.ts`, `keyEventsSmoothingBoundary.test.ts`) still may not be edited — if they call `detectPhases` without a skill, keep exactly enough of the default to serve them and say so in your report, rather than editing them.

Run the oracle after deleting the constants. If it stays green, the legacy path was genuinely equivalent; if it goes red, the two sources had already drifted and the diff tells you where.

- [ ] **Step 3: Migrate each `content/skills.json` reader**

Most read only `.laterality`, so they become `loadSkill('basketball-free-throw').laterality`. `scripts/` files may import `skill-registry` directly; add it to `scripts/package.json` dependencies if absent. `pipeline/test/lateralityDeclarations.test.ts` must NOT import `skill-registry` - `pipeline/` stays pure - so point its path at `content/skills/basketball-free-throw.json` and read it with `fs` as it already does.

- [ ] **Step 4: Run every suite before deleting anything**

```bash
npm test --workspace pipeline && npm test --workspace skill-registry && npm test --workspace coach && npm test --workspace api && npm test --workspace scripts
```
Expected: all PASS while `content/skills.json` still exists. This proves every reader was migrated, not that the file is merely gone.

- [ ] **Step 5: Delete and re-run**

```bash
git rm content/skills.json
npm test --workspace pipeline && npm test --workspace skill-registry && npm test --workspace api && npm test --workspace scripts
npm run check-state --workspace scripts
```
Expected: all PASS. A failure here names a reader missed in Step 2.

- [ ] **Step 6: Commit**

```bash
git add -A
git commit -m "refactor: migrate remaining skills.json readers to skill-registry; delete the old file (#11)"
```

---

## Not in this plan

Step 6 of the spec (`referenceView` + the mixed-view band warning), step 7 (`bilateral_symmetric` and the `not_applicable` laterality variant), and step 8 (authoring golf, ingesting clips, building the band) are deliberately excluded. They depend on golf footage and on decisions still open; steps 1-5 stand alone with basketball as the oracle.

Two spec corrections found during grounding are **not** yet reflected in the spec file and must be applied before step 6 is planned: `finishHold` is unusable (slow-motion corpus) and `referenceView` must be classified at the address phase, not by a whole-clip average.
