# Skill-Generic Coach and App Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make `coach/` and `app/` read phase order and metric display metadata from the skill declaration, so an ingested skill produces real coaching instead of silent empty feedback.

**Architecture:** The skill file is already the single source of truth for `phaseOrder` and for each metric's `label`/`unit` — `coach/` and `app/` just don't read it. This plan threads that data through `SkillConfig` (server) and `SkillContent` (HTTP, for the app), deletes both hardcoded basketball tables, and makes an unknown phase or metric throw rather than silently yielding nothing.

**Tech Stack:** TypeScript, Node workspaces, vitest, Fastify, Expo/React Native.

**Spec:** No separate spec. This closes ADR 0016 scope item 5 (`docs/decisions/0016-skill-registry-verdict.md`), which records that the consumer layer stayed basketball-literal after the registry refactor.

## Global Constraints

- **Basketball's coaching output must not change.** `coach` 18 tests and `app` 12 tests are the oracle; `coach/test/fixtures.ts`'s `makeDiff()`/`makeSkill()` describe basketball and their assertions must keep passing.
- **`coach/` does no file I/O.** It receives a `SkillConfig` from its caller; it must not import `skill-registry` or read disk. (`coach/src/types.ts:23` states this.)
- **`app/` must not import `pipeline`, `coach`, or `skill-registry`.** It talks to `api/` over HTTP only. (`app/lib/metricInfo.ts:2-9` states this.)
- **Unknown phase or metric throws a pointed error.** Never emit empty feedback for a skill the coach cannot describe. This is the behaviour change the plan exists for.
- **Never branch on skill id anywhere.**
- Failures are loud and pointed; nothing degrades silently.
- `STATE.md` ≤60 non-blank lines and `SESSION-NOTES.md` ≤15 entries, both enforced by `npm run check-state --workspace scripts`.

## Verified facts (read from the code on 2026-08-27 — do not re-derive)

- `coach/src/contract.ts` exports `PHASE_ORDER` (basketball literal), `METRIC_INFO` (six basketball metrics, **`{ label, unit }` only — no prose**), `JOINTS`, `roundForUnit`, `PhaseDiffGroup`, `groupDiffByPhase(diff)`.
- `METRIC_INFO`'s own comment already predicts this change: *"When the pipeline's metric system becomes skill-declarative … this table's source becomes the skill's own config … so callers depending on this export won't need to change, only where it's populated from."*
- `SkillConfig` (`coach/src/types.ts:24`) is `{ id, name, instructions, drills }`.
- **Three** places build a `SkillConfig` by hand from `loadSkill()`: `workers/src/coachWorker.ts:46`, `devtools/review/server.ts:64`, `scripts/analyzeAttempt.ts:65`.
- `METRIC_INFO` is consumed at `coach/src/fallback.ts:36` and `coach/src/prompt.ts:37`. `groupDiffByPhase` at `coach/src/index.ts:35`.
- `app/lib/metricInfo.ts` duplicates the table plus `UNIT_SUFFIX` and `roundForUnit`; consumed by `app/components/MetricRow.tsx:3` and `app/components/AttemptComparisonCard.tsx:5`.
- `api/src/routes/skills.ts`'s `SkillContent` is `{ id, name, instructions, drillCatalog, laterality }` — no phase or metric metadata. Mirrored in `app/lib/api.ts:107`.
- Golf's skill file already declares `phaseOrder: ["address","top","impact","finish"]` and five `metrics[]` entries each with `name`, `label`, `unit`.
- Golf is ingested: 5 reference extractions, a 5-metric band.

## File Structure

| File | Change |
|---|---|
| `coach/src/types.ts` | `SkillConfig` gains `phaseOrder: string[]` and `metrics: MetricInfo[]` |
| `coach/src/contract.ts` | Delete `PHASE_ORDER`/`METRIC_INFO`; `groupDiffByPhase(diff, phaseOrder)`; add `metricInfoFor(skill, name)` |
| `coach/src/fallback.ts`, `prompt.ts`, `index.ts` | Use `metricInfoFor` / pass `skill.phaseOrder` |
| `skill-registry/src/coachConfig.ts` | **New.** `toCoachSkillConfig(entry)` — one converter, three callers |
| `workers/src/coachWorker.ts`, `devtools/review/server.ts`, `scripts/analyzeAttempt.ts` | Use the converter |
| `api/src/routes/skills.ts` | `SkillContent` gains `phaseOrder` + `metrics` |
| `app/lib/api.ts` | Matching type |
| `app/lib/metricInfo.ts` | Table deleted; becomes skill-driven lookups; `UNIT_SUFFIX`/`roundForUnit` stay |
| `app/components/MetricRow.tsx`, `AttemptComparisonCard.tsx` | Take metric info from props |

---

### Task 1: `SkillConfig` carries phase order and metric metadata

**Files:**
- Modify: `coach/src/types.ts:24-29`
- Create: `skill-registry/src/coachConfig.ts`
- Modify: `skill-registry/src/index.ts`
- Test: `skill-registry/test/coachConfig.test.ts`

**Interfaces:**
- Produces: `export interface MetricInfo { name: string; label: string; unit: 'deg' | 's' | 'ratio' }` in `coach/src/types.ts`, re-exported from `coach`.
- Produces: `SkillConfig` = `{ id, name, instructions, drills, phaseOrder: string[], metrics: MetricInfo[] }`.
- Produces: `toCoachSkillConfig(entry: SkillDefinition): SkillConfig` in `skill-registry`.

- [ ] **Step 1: Write the failing test**

Create `skill-registry/test/coachConfig.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { loadSkill } from '../src/load';
import { toCoachSkillConfig } from '../src/coachConfig';

describe('toCoachSkillConfig', () => {
  it('carries basketball phase order and metric metadata off the skill file', () => {
    const cfg = toCoachSkillConfig(loadSkill('basketball-free-throw'));
    expect(cfg.phaseOrder).toEqual(['setup', 'dip', 'release', 'followThrough']);
    expect(cfg.metrics.find((m) => m.name === 'elbowAngle')).toEqual({
      name: 'elbowAngle', label: 'Elbow angle', unit: 'deg',
    });
    // followThroughHold is the only unit:'s' metric - a good canary that
    // units come from the file rather than a hardcoded default.
    expect(cfg.metrics.find((m) => m.name === 'followThroughHold')?.unit).toBe('s');
    expect(cfg.metrics).toHaveLength(6);
  });

  it('carries golf, whose phases and metrics share nothing with basketball', () => {
    const cfg = toCoachSkillConfig(loadSkill('golf-iron-swing'));
    expect(cfg.phaseOrder).toEqual(['address', 'top', 'impact', 'finish']);
    expect(cfg.metrics.map((m) => m.name).sort()).toEqual(
      ['earlyExtension', 'handHeightAtTop', 'headSway', 'spineTilt', 'spineTiltAtImpact'],
    );
    expect(cfg.metrics.find((m) => m.name === 'spineTilt')?.unit).toBe('deg');
  });

  it('preserves the fields the coach already relied on', () => {
    const cfg = toCoachSkillConfig(loadSkill('basketball-free-throw'));
    expect(cfg.id).toBe('basketball-free-throw');
    expect(cfg.instructions.length).toBeGreaterThan(0);
    expect(cfg.drills.length).toBeGreaterThan(0);
    expect(cfg.drills[0]).toHaveProperty('fixes');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test --workspace skill-registry`
Expected: FAIL — cannot find module `../src/coachConfig`.

- [ ] **Step 3: Extend `SkillConfig`**

In `coach/src/types.ts`, add above `SkillConfig`:

```ts
/** A metric's display metadata, read from the skill file's `metrics[]`.
 * Replaces contract.ts's hardcoded METRIC_INFO table, whose own comment
 * anticipated exactly this move. */
export interface MetricInfo {
  name: string;
  label: string;
  unit: 'deg' | 's' | 'ratio';
}
```

and extend the interface (keep its existing doc comment):

```ts
export interface SkillConfig {
  id: string;
  name: string;
  instructions: string[];
  drills: DrillSpec[];
  /** Display order for phases, from the skill file's `phaseOrder`. Was a
   * basketball literal in contract.ts. */
  phaseOrder: string[];
  /** Label and unit per metric, from the skill file's `metrics[]`. */
  metrics: MetricInfo[];
}
```

- [ ] **Step 4: Add the converter**

Create `skill-registry/src/coachConfig.ts`:

```ts
import type { SkillDefinition } from 'pipeline';

/** The coach's view of a skill. Structurally identical to `coach`'s own
 * SkillConfig, declared here rather than imported so `skill-registry` does
 * not depend on `coach` (nothing else in this package does, and the
 * dependency would only exist for a type). */
export interface CoachSkillConfig {
  id: string;
  name: string;
  instructions: string[];
  drills: SkillDefinition['drillCatalog'];
  phaseOrder: string[];
  metrics: Array<{ name: string; label: string; unit: 'deg' | 's' | 'ratio' }>;
}

/**
 * Builds the coach's SkillConfig from a loaded skill.
 *
 * Exists because THREE call sites previously rebuilt this shape by hand -
 * workers/src/coachWorker.ts, devtools/review/server.ts and
 * scripts/analyzeAttempt.ts - each with a comment noting it was a
 * deliberate duplicate of the others. That is exactly the shape that
 * produces "one caller forgot the new field" bugs, and this plan adds two
 * new fields. One converter, three callers.
 */
export function toCoachSkillConfig(entry: SkillDefinition): CoachSkillConfig {
  return {
    id: entry.id,
    name: entry.name,
    instructions: entry.instructions,
    drills: entry.drillCatalog,
    phaseOrder: entry.phaseOrder,
    metrics: entry.metrics.map((m) => ({ name: m.name, label: m.label, unit: m.unit })),
  };
}
```

Export it from `skill-registry/src/index.ts` alongside the existing exports.

- [ ] **Step 5: Run tests**

Run: `npm test --workspace skill-registry && npm run typecheck --workspace pipeline`
Expected: PASS. `coach` will not compile yet against the widened `SkillConfig` — that is Task 2.

- [ ] **Step 6: Commit**

```bash
git add coach/src/types.ts skill-registry/src/coachConfig.ts skill-registry/src/index.ts skill-registry/test/coachConfig.test.ts
git commit -m "feat: SkillConfig carries phaseOrder and metric metadata; one shared converter"
```

---

### Task 2: `coach/` reads phase order and metric info from the skill

**Files:**
- Modify: `coach/src/contract.ts` (delete `PHASE_ORDER`, `METRIC_INFO`; change `groupDiffByPhase`; add `metricInfoFor`)
- Modify: `coach/src/fallback.ts:36`, `coach/src/prompt.ts:37`, `coach/src/index.ts:17,35`
- Modify: `coach/test/fixtures.ts` (`makeSkill()` gains the two new fields)
- Test: `coach/test/contract.test.ts`

**Interfaces:**
- Consumes: `SkillConfig` with `phaseOrder`/`metrics` (Task 1).
- Produces: `groupDiffByPhase(diff: DiffResult, phaseOrder: string[]): PhaseDiffGroup[]`
- Produces: `metricInfoFor(skill: SkillConfig, name: string): MetricInfo` — **throws** if the skill declares no such metric.

- [ ] **Step 1: Write the failing test**

Append to `coach/test/contract.test.ts`:

```ts
import { metricInfoFor } from '../src/contract';
import { makeSkill } from './fixtures';

describe('metricInfoFor', () => {
  it('reads label and unit off the skill, not a hardcoded table', () => {
    expect(metricInfoFor(makeSkill(), 'elbowAngle')).toEqual({
      name: 'elbowAngle', label: 'Elbow angle', unit: 'deg',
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
    const golfish = { ...makeSkill(), phaseOrder: ['followThrough', 'setup'] };
    const groups = groupDiffByPhase(makeDiff(), golfish.phaseOrder);
    expect(groups.map((g) => g.phase)).toEqual(['followThrough', 'setup']);
  });

  it('throws when a diff names a phase the skill does not declare', () => {
    // Previously this phase was silently dropped, which is how an
    // unmigrated consumer produced empty coaching with no error.
    expect(() => groupDiffByPhase(makeDiff(), ['setup'])).toThrow(
      /diff contains phase "dip", which is not in the skill's phaseOrder/,
    );
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test --workspace coach`
Expected: FAIL — `metricInfoFor` is not exported, and `groupDiffByPhase` takes one argument.

- [ ] **Step 3: Rewrite the contract**

In `coach/src/contract.ts`: **delete** `PHASE_ORDER` and `METRIC_INFO` entirely (including `METRIC_INFO`'s comment — it described a state that no longer exists). Keep `JOINTS`, `roundForUnit`, and `PhaseDiffGroup`. Add:

```ts
/** Label and unit for one metric, off the skill's own declaration.
 *
 * Throws rather than returning a default: a metric the skill does not
 * declare means the caller is holding a diff from a different skill, and a
 * placeholder label would put a wrong number in front of an athlete. */
export function metricInfoFor(skill: SkillConfig, name: string): MetricInfo {
  const info = skill.metrics.find((m) => m.name === name);
  if (!info) {
    throw new Error(
      `metricInfoFor: metric "${name}" is not declared by skill "${skill.id}". ` +
        `Declared metrics: ${skill.metrics.map((m) => m.name).join(', ')}.`,
    );
  }
  return info;
}
```

and replace `groupDiffByPhase`:

```ts
/**
 * Regroups the metric-keyed DiffResult into the skill's declared phase
 * order.
 *
 * Throws on a phase the skill does not declare. The previous version
 * filtered against a hardcoded basketball PHASE_ORDER and silently omitted
 * anything else - which is precisely how an ingested golf attempt produced
 * empty `perPhaseFeedback` with no error at all. A phase order that does not
 * cover the diff is a mismatched skill, not an empty result.
 */
export function groupDiffByPhase(diff: DiffResult, phaseOrder: string[]): PhaseDiffGroup[] {
  const known = new Set(phaseOrder);
  for (const name of Object.keys(diff)) {
    const phase = diff[name]!.phase;
    if (!known.has(phase)) {
      throw new Error(
        `groupDiffByPhase: diff contains phase "${phase}", which is not in the skill's ` +
          `phaseOrder [${phaseOrder.join(', ')}]. The diff and the skill do not match.`,
      );
    }
  }
  const groups: PhaseDiffGroup[] = [];
  for (const phase of phaseOrder) {
    const diffs = Object.keys(diff)
      .filter((name) => diff[name]!.phase === phase)
      .map((name) => ({ name, diff: diff[name]! }));
    if (diffs.length > 0) groups.push({ phase, diffs });
  }
  return groups;
}
```

Import `SkillConfig` and `MetricInfo` from `./types` at the top of the file.

- [ ] **Step 4: Update the three consumers**

`coach/src/fallback.ts:36` — replace `const info = METRIC_INFO[worst.name];` with `const info = metricInfoFor(skill, worst.name);` and change the import on line 3 to `import { metricInfoFor, roundForUnit } from './contract';`.

`coach/src/prompt.ts:37` — replace `const info = METRIC_INFO[name];` with `const info = metricInfoFor(skill, name);` and update its import the same way. `skill` is already a parameter of `buildUserPayload`.

`coach/src/index.ts:35` — `const grouped = groupDiffByPhase(opts.diff, opts.skill.phaseOrder);`. On line 17 drop `METRIC_INFO` from the re-export and add `metricInfoFor`:

```ts
export { groupDiffByPhase, metricInfoFor, JOINTS } from './contract';
```

- [ ] **Step 5: Update the test fixture**

In `coach/test/fixtures.ts`, `makeSkill()` gains the two fields, using basketball's real values so existing assertions keep passing:

```ts
    phaseOrder: ['setup', 'dip', 'release', 'followThrough'],
    metrics: [
      { name: 'elbowAngle', label: 'Elbow angle', unit: 'deg' },
      { name: 'stanceWidthRatio', label: 'Stance width vs shoulders', unit: 'ratio' },
      { name: 'kneeBend', label: 'Knee bend', unit: 'deg' },
      { name: 'elbowFlare', label: 'Elbow flare from vertical', unit: 'deg' },
      { name: 'releaseElbowExtension', label: 'Elbow extension', unit: 'deg' },
      { name: 'followThroughHold', label: 'Follow-through hold', unit: 's' },
    ],
```

Update `coach/test/contract.test.ts` and `coach/test/fallback.test.ts`'s existing `groupDiffByPhase(...)` calls to pass `makeSkill().phaseOrder` as the second argument. **Do not change any existing assertion** — only the call signature. If an assertion needs changing to pass, stop and report it: basketball's output must not change.

- [ ] **Step 6: Run tests**

Run: `npm test --workspace coach && npm run typecheck --workspace pipeline`
Expected: PASS, 20+ tests. Every pre-existing assertion unchanged.

- [ ] **Step 7: Prove the new guards have teeth**

Make `metricInfoFor` return `{ name, label: name, unit: 'deg' }` instead of throwing; confirm the "throws a pointed error" test fails; revert. Then make `groupDiffByPhase` skip unknown phases instead of throwing; confirm the phase test fails; revert. Report both outputs.

- [ ] **Step 8: Commit**

```bash
git add coach/src coach/test
git commit -m "feat: coach reads phase order and metric labels from the skill, throws on mismatch"
```

---

### Task 3: The three SkillConfig builders use the shared converter

**Files:**
- Modify: `workers/src/coachWorker.ts:46-49`
- Modify: `devtools/review/server.ts:64`
- Modify: `scripts/analyzeAttempt.ts:65`

**Interfaces:**
- Consumes: `toCoachSkillConfig` (Task 1), widened `SkillConfig` (Task 2).

- [ ] **Step 1: Replace `coachWorker.ts`'s builder**

`workers/src/coachWorker.ts` currently has:

```ts
function loadSkillConfig(skill: string): SkillConfig {
  const entry = loadSkill(skill);
  return { id: entry.id, name: entry.name, instructions: entry.instructions, drills: entry.drillCatalog as DrillSpec[] };
}
```

Replace the body with `return toCoachSkillConfig(loadSkill(skill)) as SkillConfig;`, import `toCoachSkillConfig` from `skill-registry`, and drop the now-unused `DrillSpec` import if nothing else uses it. Keep the existing doc comment about `loadSkill` reading fresh per call.

- [ ] **Step 2: Replace the other two**

`devtools/review/server.ts:64`'s `skillConfigFor` and `scripts/analyzeAttempt.ts:65`'s `skillConfig` const: same substitution. Both files already import from `skill-registry`. Their comments say they are deliberate duplicates of `coachWorker`'s version — replace those comments with one noting the shared converter now owns this shape.

- [ ] **Step 3: Typecheck and test**

Run:
```bash
npx tsc --noEmit -p scripts && npx tsc --noEmit -p api && npm test --workspace workers && npm test --workspace scripts && npm test --workspace coach
```
Expected: all clean. A missed builder shows up as a type error on the two new required fields — that is the point of making them required rather than optional.

- [ ] **Step 4: Commit**

```bash
git add workers/src/coachWorker.ts devtools/review/server.ts scripts/analyzeAttempt.ts
git commit -m "refactor: one shared toCoachSkillConfig for all three SkillConfig builders"
```

---

### Task 4: `api/` serves phase order and metric metadata to the app

**Files:**
- Modify: `api/src/routes/skills.ts:5-14,25-28`
- Modify: `app/lib/api.ts:107-115`
- Test: `api/test/skills.test.ts` (create if absent; check first)

**Interfaces:**
- Produces: `SkillContent` gains `phaseOrder: string[]` and `metrics: Array<{ name: string; label: string; unit: 'deg' | 's' | 'ratio' }>`.

- [ ] **Step 1: Write the failing test**

`api/test/` contains only `attempts.test.ts`, so create `api/test/skills.test.ts`. The harness is verified: `buildServer(store, queue)` from `../src/server` (both params have defaults), then `app.inject({ method, url })` and `res.json()`. `registerSkillRoutes(app, store)` needs the store only for `GET /v1/skills`; the `/content` route reads `skill-registry` off disk and needs no store behaviour, so a bare `{}` cast is enough for these two tests. Do NOT `vi.mock('pipeline')` — `attempts.test.ts` does that for its own control-flow reasons and it would defeat the point here.

```ts
it('serves the skill phase order and metric metadata the app needs to render', async () => {
  const res = await app.inject({ method: 'GET', url: '/v1/skills/basketball-free-throw/content' });
  expect(res.statusCode).toBe(200);
  const body = res.json();
  expect(body.phaseOrder).toEqual(['setup', 'dip', 'release', 'followThrough']);
  expect(body.metrics.find((m: any) => m.name === 'followThroughHold')).toEqual({
    name: 'followThroughHold', label: 'Follow-through hold', unit: 's',
  });
});

it('serves golf, whose phases share nothing with basketball', async () => {
  const res = await app.inject({ method: 'GET', url: '/v1/skills/golf-iron-swing/content' });
  expect(res.statusCode).toBe(200);
  expect(res.json().phaseOrder).toEqual(['address', 'top', 'impact', 'finish']);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `npm test --workspace api`
Expected: FAIL — `body.phaseOrder` is `undefined`.

- [ ] **Step 3: Widen `SkillContent`**

In `api/src/routes/skills.ts`, add to the interface:

```ts
  /** The app renders phases in this order and labels metrics from this
   * table. Previously both were hardcoded basketball literals in
   * app/lib/metricInfo.ts, a hand-synced duplicate of coach's own table -
   * so a newly ingested skill rendered nothing. */
  phaseOrder: string[];
  metrics: Array<{ name: string; label: string; unit: 'deg' | 's' | 'ratio' }>;
```

and populate both in `loadSkillContent` from `entry.phaseOrder` and `entry.metrics.map(...)`. Mirror the same two fields into `app/lib/api.ts`'s `SkillContent`.

- [ ] **Step 4: Run tests**

Run: `npm test --workspace api && npx tsc --noEmit -p api`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add api/src/routes/skills.ts api/test app/lib/api.ts
git commit -m "feat: /v1/skills/:id/content serves phaseOrder and metric metadata"
```

---

### Task 5: `app/` renders from the served skill, duplicate table deleted

**Files:**
- Modify: `app/lib/metricInfo.ts` (delete `METRIC_INFO`, `PHASE_ORDER`, `MetricName`)
- Modify: `app/components/MetricRow.tsx:3,13-23`
- Modify: `app/components/AttemptComparisonCard.tsx:5,54-55`
- Test: `app/` existing suite (12 tests)

**Interfaces:**
- Consumes: `SkillContent.phaseOrder` and `SkillContent.metrics` (Task 4).
- Produces: `groupDiffByPhase(diffs: Record<string, MetricDiff>, phaseOrder: string[]): PhaseDiffGroup[]`
- Produces: `metricInfoFor(metrics: MetricInfo[], name: string): MetricInfo` — throws on unknown.

- [ ] **Step 1: Rewrite `app/lib/metricInfo.ts`**

Delete `METRIC_INFO`, `PHASE_ORDER`, and the `MetricName` union. Keep `MetricUnit`, `UNIT_SUFFIX`, `roundForUnit` (pure formatting, no skill knowledge). Replace the top comment — it justified a duplication that no longer exists:

```ts
// Formatting helpers only. The metric table that used to live here was a
// hand-synced duplicate of coach/src/contract.ts's METRIC_INFO, and drifting
// copies of a table keyed by skill-specific metric names is exactly why a
// newly ingested skill rendered nothing. Labels, units and phase order now
// arrive from GET /v1/skills/:id/content - the app still has no dependency
// on pipeline/coach/skill-registry, it just reads what api/ serves.

export interface MetricInfo {
  name: string;
  label: string;
  unit: MetricUnit;
}

/** Throws rather than defaulting: a metric the skill did not declare means
 * this screen is holding another skill's diff, and a placeholder label would
 * put a wrong number in front of an athlete. */
export function metricInfoFor(metrics: MetricInfo[], name: string): MetricInfo {
  const info = metrics.find((m) => m.name === name);
  if (!info) {
    throw new Error(`metricInfoFor: metric "${name}" was not served by this skill's content`);
  }
  return info;
}
```

and make `groupDiffByPhase` take the order:

```ts
export function groupDiffByPhase(
  diffs: Record<string, MetricDiff>,
  phaseOrder: string[],
): PhaseDiffGroup[] {
  const groups: PhaseDiffGroup[] = [];
  for (const phase of phaseOrder) {
    const entries = Object.keys(diffs)
      .filter((name) => diffs[name]?.phase === phase)
      .map((name) => ({ name, diff: diffs[name]! }));
    if (entries.length > 0) groups.push({ phase, diffs: entries });
  }
  return groups;
}
```

Change `PhaseDiffGroup.diffs` to `Array<{ name: string; diff: MetricDiff }>`.

- [ ] **Step 2: Update the two components**

`app/components/MetricRow.tsx` — its `name` prop becomes `string`, and it takes the metric list. Replace `const info = METRIC_INFO[name];` with `const info = metricInfoFor(metrics, name);` and add `metrics: MetricInfo[]` to its props. Update its import.

`app/components/AttemptComparisonCard.tsx:54-55` — it currently does `PHASE_ORDER.filter(...)` and `groupDiffByPhase(attempt.diffs)`. **It already receives `skillContent` as a prop** (verified: `app/app/session.tsx:85` and `:112` both pass it), so no plumbing is needed — use `skillContent.phaseOrder` and `skillContent.metrics` and pass the metric list down to `MetricRow`.

- [ ] **Step 3: Run tests and typecheck**

Run: `npm test --workspace app && npx tsc --noEmit -p app`
Expected: PASS, 12 tests. If a test asserts on the deleted `METRIC_INFO`, update it to supply the metric list instead — but **do not weaken an assertion** to make it pass.

- [ ] **Step 4: Verify the whole app still typechecks and builds for web**

Run: `cd app && npx expo export --platform web --output-dir /tmp/expo-check 2>&1 | tail -5; rm -rf /tmp/expo-check`
Expected: completes without a TypeScript or bundling error. (A device build is blocked for unrelated reasons — see `STATE.md`.)

- [ ] **Step 5: Commit**

```bash
git add app/lib/metricInfo.ts app/components
git commit -m "feat: app renders phases and metric labels from the served skill content"
```

---

### Task 6: Prove golf produces real coaching end to end

**Files:**
- Test: `coach/test/golfCoaching.test.ts` (create)
- Modify: `STATE.md`, `SESSION-NOTES.md`, `docs/decisions/0016-skill-registry-verdict.md`

**Interfaces:**
- Consumes: everything above.

This is the task that proves the bug is actually gone. Before this plan, golf's phases matched nothing and `fallbackCoaching` returned empty `perPhaseFeedback` with no error.

- [ ] **Step 1: Write the test**

Create `coach/test/golfCoaching.test.ts`. `coach` does no file I/O, so the golf config is built inline here rather than loaded — matching `fixtures.ts`'s existing approach.

```ts
import { describe, it, expect } from 'vitest';
import { groupDiffByPhase } from '../src/contract';
import { fallbackCoaching } from '../src/fallback';
import type { DiffResult } from 'pipeline';
import type { SkillConfig } from '../src/types';

/** Golf's real declaration, mirrored from content/skills/golf-iron-swing.json.
 * Structural, not loaded: coach does no file I/O. */
function golfSkill(): SkillConfig {
  return {
    id: 'golf-iron-swing',
    name: 'Golf iron swing (down the line)',
    instructions: ['Film from down the line.'],
    drills: [],
    phaseOrder: ['address', 'top', 'impact', 'finish'],
    metrics: [
      { name: 'spineTilt', label: 'Spine tilt at address', unit: 'deg' },
      { name: 'spineTiltAtImpact', label: 'Spine tilt at impact', unit: 'deg' },
      { name: 'earlyExtension', label: 'Hip thrust toward the ball', unit: 'ratio' },
      { name: 'headSway', label: 'Head sway', unit: 'ratio' },
      { name: 'handHeightAtTop', label: 'Hand height at the top', unit: 'ratio' },
    ],
  };
}

/** Values in the range the real 5-clip band produced (spineTilt mean 20.77,
 * handHeightAtTop mean 1.70), with two metrics pushed out of band. */
function golfDiff(): DiffResult {
  return {
    spineTilt: { phase: 'address', userValue: 28.4, referenceMean: 20.8, referenceRange: [18.7, 24.8], deltaFromMean: 7.6, inBand: false },
    handHeightAtTop: { phase: 'top', userValue: 1.68, referenceMean: 1.70, referenceRange: [1.62, 2.05], deltaFromMean: -0.02, inBand: true },
    spineTiltAtImpact: { phase: 'impact', userValue: 19.0, referenceMean: 19.0, referenceRange: [15.8, 26.4], deltaFromMean: 0, inBand: true },
    earlyExtension: { phase: 'impact', userValue: 0.21, referenceMean: 0.05, referenceRange: [0.004, 0.079], deltaFromMean: 0.16, inBand: false },
    headSway: { phase: 'impact', userValue: -0.04, referenceMean: -0.04, referenceRange: [-0.12, 0.003], deltaFromMean: 0, inBand: true },
  } as unknown as DiffResult;
}

describe('golf produces real coaching', () => {
  it('groups golf diffs into golf phases', () => {
    const groups = groupDiffByPhase(golfDiff(), golfSkill().phaseOrder);
    // `finish` has no metric declared, so it is absent - that is correct,
    // not the silent-empty bug (which produced ZERO groups).
    expect(groups.map((g) => g.phase)).toEqual(['address', 'top', 'impact']);
  });

  it('emits non-empty per-phase feedback naming golf metrics', () => {
    const skill = golfSkill();
    const out = fallbackCoaching(groupDiffByPhase(golfDiff(), skill.phaseOrder), skill);
    expect(Object.keys(out.perPhaseFeedback)).toEqual(['address', 'top', 'impact']);
    for (const fb of Object.values(out.perPhaseFeedback)) {
      expect(fb!.feedback.length).toBeGreaterThan(0);
    }
    // The regression this whole plan exists for: before it, this was `{}`.
    expect(out.perPhaseFeedback.address!.feedback).toContain('Spine tilt at address');
    expect(out.perPhaseFeedback.impact!.feedback).toContain('Hip thrust toward the ball');
    expect(out.overallFeedback.length).toBeGreaterThan(0);
  });
});
```

- [ ] **Step 2: Run it**

Run: `npm test --workspace coach`
Expected: PASS.

- [ ] **Step 3: Prove it would have caught the original bug**

Temporarily restore a hardcoded basketball phase order — pass `['setup','dip','release','followThrough']` instead of `skill.phaseOrder` in the second test. With Task 2's guard this now **throws**; before Task 2 it returned `[]` and empty feedback. Either way the test fails. Revert and confirm green. Report the observed output.

- [ ] **Step 4: Update the record**

`docs/decisions/0016-skill-registry-verdict.md` — scope item 5 said the consumer layer is basketball-literal. Mark it resolved, naming this plan, and keep the note that widening `Phase`/`MetricName` to `string` turned compile errors into runtime ones (still true, and the reason the new throws matter).

`STATE.md` — remove "Golf is ingested but emits NO coaching" from § Blocked, and record under § Works today that golf produces coaching, **with the command that verified it**. Stay ≤60 non-blank lines.

`SESSION-NOTES.md` — prepend one entry: the two tables are gone, `SkillConfig`/`SkillContent` carry `phaseOrder` + `metrics`, unknown phase/metric now throws instead of yielding empty feedback, and `toCoachSkillConfig` is the one converter (so a fourth caller cannot forget the fields).

- [ ] **Step 5: Full gates**

```bash
npm test --workspace pipeline && npm test --workspace coach && npm test --workspace skill-registry \
  && npm test --workspace reference-bands && npm test --workspace api && npm test --workspace workers \
  && npm test --workspace scripts && npm test --workspace app \
  && npm run typecheck --workspace pipeline && npm run check-state --workspace scripts
```

- [ ] **Step 6: Commit**

```bash
git add coach/test/golfCoaching.test.ts STATE.md SESSION-NOTES.md docs/decisions/0016-skill-registry-verdict.md
git commit -m "test: golf produces real coaching; close ADR 0016 scope item 5"
```

---

## Self-Review

**Coverage.** ADR 0016 scope item 5 named `coach/`'s `PHASE_ORDER`/`METRIC_INFO` and `app/`'s `MetricRow`. Tasks 2 and 5 remove both; Tasks 1, 3, 4 carry the data; Task 6 proves it and closes the record.

**Design note vs. the original framing.** The recommendation this plan came from said "coach keeps coaching prose keyed by metric name." Reading the code, `METRIC_INFO` holds **only** `{ label, unit }` — there is no prose. So it is deleted outright rather than split, which is simpler than the framing implied.

**Type consistency.** `MetricInfo` is `{ name, label, unit }` in `coach/src/types.ts` (Task 1), structurally mirrored in `skill-registry/src/coachConfig.ts` (Task 1), served by `api/` (Task 4), and re-declared in `app/lib/metricInfo.ts` (Task 5) because the app may not import the other packages. `groupDiffByPhase` takes `(diff, phaseOrder)` in both `coach` (Task 2) and `app` (Task 5). `metricInfoFor` differs deliberately: `(skill, name)` in coach where a `SkillConfig` is in hand, `(metrics, name)` in the app where only the served array is.

**Risk checked and closed.** I initially wrote that Task 5 would need skill content threaded from `AttemptComparisonCard`'s callers and left it as "trace them." I then read the callers: `app/app/session.tsx:85` and `:112` already pass `skillContent`, so the plumbing exists and the task is a straight substitution. Verifying rather than leaving it as an instruction is the single change I made to how this plan was written, after the previous one accumulated defects from unverified snippets.

**Behaviour change to flag.** Task 2 makes `groupDiffByPhase` throw where it previously filtered silently. Any caller holding a diff whose phases are not in the skill's `phaseOrder` now fails loudly. That is the intent, but it means a mismatched skill/diff pair that used to produce quiet nonsense now produces an error — including, potentially, on old `attempt_evaluations` rows re-rendered by `devtools/review`.
