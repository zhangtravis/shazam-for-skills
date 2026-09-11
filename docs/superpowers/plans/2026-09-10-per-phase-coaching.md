# Per-Phase Coaching Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the results page's raw angle deltas with a per-phase verdict, a grounded three-beat explanation, a labelled frame highlight mirrored onto the reference still, and stills large enough to read on a phone.

**Architecture:** `CoachOutput.perPhaseFeedback` already carries one coaching line per phase and the app already discards it. This plan widens that structure (severity, headline, observation, whyItMatters, correction), grounds the mechanism claim in authored per-metric copy, clamps the model's severity against the diff so the verdict can never contradict the numbers below it, threads a severity colour through the existing `buildOverlayPlan` callout, adds one narrow route serving the reference clip's key-frame landmarks so the app can draw a matching ring over the reference still in React, and restructures the phase block.

**Tech Stack:** TypeScript, Node workspaces (`pipeline`, `coach`, `skill-registry`, `api`, `workers`, `app`, `scripts`, `devtools`), Vitest, Fastify, Supabase, React Native / Expo.

**Spec:** `docs/superpowers/specs/2026-09-10-per-phase-coaching-design.md`

## Global Constraints

- `pipeline/` stays pure: no filesystem, no network, no Node-only imports.
- All storage paths go through `supabase-client/src/paths.ts`. Never an inline template string.
- `app/` never talks to Supabase directly, only to `api/`. Do not add a Supabase client to `app/`.
- `app/` must not import `coach` or `pipeline` for **values** except where it already does (`app/lib/overlayRender.ts` imports `buildOverlayPlan` from `pipeline`). Types are fine.
- `claude-sonnet-5` rejects a non-default `temperature` with a 400. Do not add one. Grounding comes from the strict tool schema and forced `tool_choice`.
- Gates before any push: `npm test --workspace pipeline` and `npm run check-state --workspace scripts`. Both must pass. CI is disabled; nothing runs them for you.
- Work lands on `main` directly (ADR 0008). Commit messages carry `Closes #N` when an issue exists.
- Adding a real-clip test assertion beats adding a synthetic one. Where a real-diff fixture exists (`coach/test/golfCoaching.test.ts`, `coach/test/fixtures.ts`), extend it rather than writing a parallel synthetic suite.
- Severity enum values are exactly `'good' | 'minor' | 'major'`. Field names are exactly `severity`, `headline`, `observation`, `whyItMatters`, `correction`, `priorityJoint`, and the legacy `feedback`.
- Landmark image coordinates are already normalized to [0, 1] (`pipeline/src/types.ts` line 1). Never multiply or divide them by frame dimensions.

---

## File Structure

**`pipeline/`**
- Modify `src/skill.ts` — `MetricDecl` gains required `whyItMatters: string`.
- Modify `src/overlay.ts` — `OVERLAY_STYLE.flagMinor`; `buildOverlayPlan` takes an optional callout colour.
- Create `src/project.ts` — `projectLandmark`, the normalized-to-letterboxed-box projection.
- Modify `src/index.ts` — export the above.

**`skill-registry/`**
- Modify `src/validate.ts` — reject a metric missing `whyItMatters`.
- Modify `src/coachConfig.ts` — carry `whyItMatters` into `CoachSkillConfig.metrics`.

**`content/skills/`**
- Modify `basketball-free-throw.json`, `golf-iron-swing.json` — eleven authored `whyItMatters` lines.

**`coach/`**
- Modify `src/types.ts` — `Severity`, the widened `PhaseFeedback`, `MetricInfo.whyItMatters`.
- Modify `src/schema.ts` — the widened tool schema.
- Modify `src/prompt.ts` — per-field instructions and `why_it_matters` in the payload.
- Create `src/severity.ts` — `severityForPhase`, the deterministic clamp.
- Modify `src/index.ts` — `parseResult` applies the clamp.
- Modify `src/fallback.ts` — produce the widened shape without a model.
- Modify `src/stubClient.ts` — the canned response matches the new schema.

**`workers/`, `scripts/`, `devtools/`**
- Modify `workers/src/evaluateJob.ts`, `scripts/analyzeAttempt.ts`, `devtools/review/server.ts` — `derivePriorFlaws` reads `headline`, falling back to legacy `feedback`.
- Modify `scripts/analyzeAttempt.ts`, `devtools/review/server.ts` — render the new fields in their local artifacts.

**`api/`**
- Create `src/routes/referenceFrames.ts` — `GET /v1/skills/:id/reference-frames`, with an in-process memo.
- Modify `src/server.ts` — register it.

**`app/`**
- Modify `lib/api.ts` — widened `PhaseFeedback`; `getReferenceFrames` plus its per-skill cache.
- Create `lib/calloutCaption.ts` — `calloutCaption(joint, side)`.
- Create `lib/severityStyle.ts` — severity to label, chip colour, callout colour.
- Create `components/SeverityChip.tsx` — the verdict chip.
- Create `components/PhaseBlock.tsx` — one phase: chip, headline, stills, caption, beats, metric rows.
- Modify `components/AttemptComparisonCard.tsx` — card chrome and phase iteration only.
- Modify `lib/overlayRender.ts`, `lib/renderCallout.ts` — thread the callout colour through.
- Modify `theme.ts` — `flagMinor`, `flagMinorSoft`.

**Docs**
- `README.md`, `STATE.md`, `SESSION-NOTES.md`, `.claude/skills/adding-a-movement/SKILL.md`, `docs/PIPELINE.md`.

---

### Task 1: Authored `whyItMatters` on every metric

Grounding for the explanation the model writes. Required, not optional, so an unauthored metric breaks at load time rather than producing a phase that silently drops its explanation.

**Files:**
- Modify: `pipeline/src/skill.ts` (the `MetricDecl` interface, around line 15-18)
- Modify: `skill-registry/src/validate.ts` (inside `for (const metric of skill.metrics)`, around line 62)
- Modify: `skill-registry/src/coachConfig.ts` (`CoachSkillConfig.metrics`, `toCoachSkillConfig`)
- Modify: `coach/src/types.ts` (`MetricInfo`)
- Modify: `content/skills/basketball-free-throw.json`, `content/skills/golf-iron-swing.json`
- Test: `skill-registry/test/load.test.ts` (there is no `validate.test.ts`; every validation rule in this package is tested here)

**Interfaces:**
- Consumes: nothing.
- Produces: `MetricDecl.whyItMatters: string` (required); `CoachSkillConfig['metrics'][number].whyItMatters: string`; `coach`'s `MetricInfo.whyItMatters: string`.

- [ ] **Step 1: Write the failing test**

Append to `skill-registry/test/load.test.ts`, using the exact pattern every other rejection test in that file uses — spread a real loaded skill and override `metrics` with the one bad entry:

```ts
  it('rejects a metric that does not declare whyItMatters', () => {
    const s = loadSkill('basketball-free-throw');
    const { whyItMatters, ...withoutIt } = s.metrics[0]!;
    expect(() => validateSkill({ ...s, metrics: [withoutIt as typeof s.metrics[0]] }))
      .toThrow(/does not declare whyItMatters/);
  });

  it('rejects a metric whose whyItMatters is blank', () => {
    const s = loadSkill('basketball-free-throw');
    expect(() => validateSkill({ ...s, metrics: [{ ...s.metrics[0]!, whyItMatters: '   ' }] }))
      .toThrow(/does not declare whyItMatters/);
  });
```

The existing `it('accepts every drill in the real skill files')` case already loads both real skill files through `validateSkill`, so once Step 6 authors the copy it covers the accept direction with no new test.

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test --workspace skill-registry`
Expected: FAIL — neither new test throws, because nothing validates the field yet. Note the destructuring in the first test will also raise a TypeScript error until Step 3 adds the field; that is expected at this point.

- [ ] **Step 3: Add the field to `MetricDecl`**

In `pipeline/src/skill.ts`, directly after the `unit` field:

```ts
  unit: 'deg' | 's' | 'ratio';
  // Plain-English mechanism: what this measurement being off actually does to
  // the movement. The ONE thing in a coaching response that is not derivable
  // from the numbers, so it is authored here rather than left to the model -
  // see docs/superpowers/specs/2026-09-10-per-phase-coaching-design.md § 3.
  // The coach is given this text and may combine and rephrase it across a
  // phase's flagged metrics; it may not assert a mechanism absent from it.
  // Required, so an unauthored metric fails at load time instead of producing
  // a phase whose explanation is silently missing.
  whyItMatters: string;
```

- [ ] **Step 4: Validate it**

In `skill-registry/src/validate.ts`, as the first check inside `for (const metric of skill.metrics)`:

```ts
    if (typeof metric.whyItMatters !== 'string' || metric.whyItMatters.trim() === '') {
      throw new Error(
        `${label}: metric "${metric.name}" does not declare whyItMatters - every metric must ` +
          `carry the plain-English mechanism the coach grounds its explanation in. See ` +
          `docs/superpowers/specs/2026-09-10-per-phase-coaching-design.md § 3.`,
      );
    }
```

- [ ] **Step 5: Carry it through `coachConfig`**

In `skill-registry/src/coachConfig.ts`, widen the declared shape and the mapper:

```ts
  metrics: Array<{ name: string; label: string; unit: 'deg' | 's' | 'ratio'; whyItMatters: string }>;
```

```ts
    metrics: entry.metrics.map((m) => ({ name: m.name, label: m.label, unit: m.unit, whyItMatters: m.whyItMatters })),
```

In `coach/src/types.ts`, add the matching required field to `MetricInfo`:

```ts
export interface MetricInfo {
  name: string;
  label: string;
  unit: 'deg' | 's' | 'ratio';
  /** Authored mechanism copy from the skill file - see MetricDecl.whyItMatters
   * (pipeline/src/skill.ts). The coach grounds `PhaseFeedback.whyItMatters` in
   * this; the deterministic fallback quotes it verbatim. */
  whyItMatters: string;
}
```

- [ ] **Step 6: Author the eleven lines**

Add a `whyItMatters` key to every object in `metrics[]` in both skill files. Use exactly these, which are written to be true of the measurement rather than of any particular athlete, and to read as one clause the model can combine with another:

`content/skills/basketball-free-throw.json`:
- `elbowAngle` — `"The shooting elbow's angle at setup sets where the ball starts its path. Too open and the shot becomes a push from the chest; too closed and there is no room left to extend through the ball."`
- `stanceWidthRatio` — `"Stance width is what the whole shot balances on. Too narrow and the body sways to find stability mid-shot; too wide and the legs cannot drive straight up, so power comes from the arms instead."`
- `kneeBend` — `"The dip is where a free throw's power comes from. Too shallow and the arms have to supply the distance, which is what makes a shot flat and short; too deep and the rhythm lengthens and timing drifts between attempts."`
- `elbowFlare` — `"An elbow that drifts away from the body at release sends the ball across the target line rather than along it. That turns a miss into a left or right miss, which is far harder to correct by feel than a short one."`
- `releaseElbowExtension` — `"Full extension at release is what puts the last of the arm's speed into the ball and lets the wrist finish the same way each time. Stopping short leaves the shot's distance to be made up by the shoulder, which varies attempt to attempt."`
- `followThroughHold` — `"Holding the follow-through is not decoration; it is the evidence that nothing pulled away early. A hand that drops immediately usually means the release was being steered rather than let go."`

`content/skills/golf-iron-swing.json`:
- `spineTilt` — `"Spine tilt at address sets the plane the whole swing turns on. Standing too upright leaves no room to rotate under the ball; bending too far forces the hands to lift rather than turn."`
- `spineTiltAtImpact` — `"Matching the address tilt at impact is what lets the club return to the ball on the path it left on. Standing up through the strike shortens that path and is the usual cause of thin contact."`
- `earlyExtension` — `"Hips moving toward the ball through impact crowd the hands, so the arms have to straighten early and the spine has to rise to make room. That is what turns a good backswing into a thin or blocked strike."`
- `headSway` — `"The head is the swing's fixed reference. Sliding it toward the target moves the low point of the arc with it, so the club bottoms out past the ball and catches it thin."`
- `handHeightAtTop` — `"Hand height at the top is how much swing there is to deliver. Too low and there is no arc left to build speed in; too high and the arms have lifted away from the body's turn rather than travelled with it."`

- [ ] **Step 7: Run the tests**

Run: `npm test --workspace skill-registry && npm test --workspace pipeline && npm test --workspace coach`
Expected: PASS. `coach` will not compile until its fixture carries the field: `makeSkill()` in `coach/test/fixtures.ts` returns six `metrics` literals (`elbowAngle`, `stanceWidthRatio`, `kneeBend`, `elbowFlare`, `releaseElbowExtension`, `followThroughHold`) that now each need a `whyItMatters`. Use the authored basketball text from Step 6 verbatim, so a fixture assertion and a real attempt read the same words.

- [ ] **Step 8: Commit**

```bash
git add pipeline/src/skill.ts skill-registry/src/validate.ts skill-registry/src/coachConfig.ts skill-registry/test/validate.test.ts coach/src/types.ts coach/test/fixtures.ts content/skills/
git commit -m "feat(content): author whyItMatters on every skill metric

Grounds the coach's mechanism claim in authored copy rather than model
recall. Required rather than optional so an unauthored metric fails at
load time instead of silently dropping a phase's explanation."
```

---

### Task 2: Deterministic severity

The clamp that makes a verdict incapable of contradicting the numbers rendered directly beneath it. Written and tested before anything calls it.

**Files:**
- Create: `coach/src/severity.ts`
- Modify: `coach/src/types.ts` (add `Severity`)
- Test: `coach/test/severity.test.ts`

**Interfaces:**
- Consumes: `MetricDiff` from `pipeline` (`{ phase, userValue, referenceMean, referenceRange: [number, number], deltaFromMean, inBand }`).
- Produces: `export type Severity = 'good' | 'minor' | 'major'` and `export function severityForPhase(diffs: Array<{ name: string; diff: MetricDiff }>): Severity`.

- [ ] **Step 1: Write the failing test**

Create `coach/test/severity.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import type { MetricDiff } from 'pipeline';
import { severityForPhase } from '../src/severity';

function diff(over: Partial<MetricDiff> = {}): MetricDiff {
  return { phase: 'impact', userValue: 10, referenceMean: 10, referenceRange: [8, 12], deltaFromMean: 0, inBand: true, ...over };
}

describe('severityForPhase', () => {
  it('is good when every metric is in band', () => {
    expect(severityForPhase([{ name: 'a', diff: diff() }, { name: 'b', diff: diff() }])).toBe('good');
  });

  it('is good for a phase with no metrics at all', () => {
    // golf's `finish` is detected but measures nothing (finishHold deferred).
    expect(severityForPhase([])).toBe('good');
  });

  it('is minor when a metric is out of band but within one band width of the mean', () => {
    // band width is 12 - 8 = 4; delta of 3 is outside the band but under it.
    expect(severityForPhase([{ name: 'a', diff: diff({ inBand: false, deltaFromMean: 3 }) }])).toBe('minor');
  });

  it('is major when the worst delta exceeds the full band width', () => {
    expect(severityForPhase([{ name: 'a', diff: diff({ inBand: false, deltaFromMean: 5 }) }])).toBe('major');
  });

  it('measures the delta by absolute value, so a negative delta can be major', () => {
    expect(severityForPhase([{ name: 'a', diff: diff({ inBand: false, deltaFromMean: -5 }) }])).toBe('major');
  });

  it('caps at minor when the reference range is degenerate', () => {
    // lo === hi means only one reference clip existed, so any deviation flags
    // and the band width is 0 - every out-of-band metric would read major.
    expect(severityForPhase([{ name: 'a', diff: diff({ inBand: false, deltaFromMean: 99, referenceRange: [10, 10] }) }])).toBe('minor');
  });

  it('takes the worst metric in the phase, not the first', () => {
    const diffs = [
      { name: 'a', diff: diff({ inBand: false, deltaFromMean: 1 }) },
      { name: 'b', diff: diff({ inBand: false, deltaFromMean: 9 }) },
    ];
    expect(severityForPhase(diffs)).toBe('major');
  });

  it('ignores in-band metrics when picking the worst', () => {
    const diffs = [
      { name: 'a', diff: diff({ inBand: true, deltaFromMean: 99 }) },
      { name: 'b', diff: diff({ inBand: false, deltaFromMean: 3 }) },
    ];
    expect(severityForPhase(diffs)).toBe('minor');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test --workspace coach -- severity`
Expected: FAIL — `Cannot find module '../src/severity'`.

- [ ] **Step 3: Add the `Severity` type**

In `coach/src/types.ts`, above `PhaseFeedback`:

```ts
/** How far out of band a phase is, derived from the diff and never taken
 * from the model - see severity.ts. Drives the verdict chip's colour and the
 * flaw callout's colour. */
export type Severity = 'good' | 'minor' | 'major';
```

- [ ] **Step 4: Write the implementation**

Create `coach/src/severity.ts`:

```ts
import type { MetricDiff } from 'pipeline';
import type { Severity } from './types';

/**
 * A phase's severity, computed from its own diffs alone.
 *
 * Deliberately NOT asked of the model. The app renders this as a coloured
 * verdict directly above the phase's metric rows, so a model-chosen 'good'
 * on a phase whose rows read "Focus here" would be a card contradicting
 * itself - which is exactly the kind of wrong number in front of an athlete
 * that contract.ts's metricInfoFor already throws rather than tolerate.
 *
 * `'major'` means the worst out-of-band metric sits more than the FULL band
 * width from the reference mean. Note the band's own edge is only half a band
 * width from the mean, so 'major' is roughly twice as far out as merely
 * leaving the band - deliberate, so the label stays rare enough to mean
 * something.
 */
export function severityForPhase(diffs: Array<{ name: string; diff: MetricDiff }>): Severity {
  const outOfBand = diffs.filter(({ diff }) => !diff.inBand);
  if (outOfBand.length === 0) return 'good';

  const worst = outOfBand.reduce((a, b) =>
    Math.abs(b.diff.deltaFromMean) > Math.abs(a.diff.deltaFromMean) ? b : a,
  );
  const [lo, hi] = worst.diff.referenceRange;
  // lo === hi means only ONE reference clip existed for this metric, so the
  // band has no width and every deviation flags. The system prompt already
  // tells the model to treat those gently; a zero-width band would otherwise
  // make every such metric 'major' by arithmetic rather than by judgment.
  if (lo === hi) return 'minor';

  return Math.abs(worst.diff.deltaFromMean) > hi - lo ? 'major' : 'minor';
}
```

- [ ] **Step 5: Export it**

In `coach/src/index.ts`, alongside the existing re-exports:

```ts
export { severityForPhase } from './severity';
```

- [ ] **Step 6: Run the tests**

Run: `npm test --workspace coach -- severity`
Expected: PASS, 8 tests.

- [ ] **Step 7: Commit**

```bash
git add coach/src/severity.ts coach/src/types.ts coach/src/index.ts coach/test/severity.test.ts
git commit -m "feat(coach): derive phase severity from the diff, not the model

A verdict chip rendered above a phase's metric rows must not be able to
contradict them. Computed from inBand and the band width instead."
```

---

### Task 3: The widened coach contract

Schema, prompt, and `parseResult`. This is the task that changes what Claude is asked for and what comes back.

**Files:**
- Modify: `coach/src/types.ts` (`PhaseFeedback`)
- Modify: `coach/src/schema.ts` (`buildCoachTool`)
- Modify: `coach/src/prompt.ts` (`buildSystemPrompt`, `buildUserPayload`)
- Modify: `coach/src/index.ts` (`parseResult`, `requestCoaching`)
- Modify: `coach/src/stubClient.ts`
- Test: `coach/test/generateFeedback.test.ts`, `coach/test/prompt.test.ts`, `coach/test/golfCoaching.test.ts`, `coach/test/stubClient.test.ts`

**Interfaces:**
- Consumes: `severityForPhase` (Task 2); `MetricInfo.whyItMatters` (Task 1).
- Produces: the widened `PhaseFeedback`:

```ts
export interface PhaseFeedback {
  severity: Severity;
  headline: string;
  observation: string;
  whyItMatters: string | null;
  correction: string | null;
  priorityJoint: Joint | null;
  /** LEGACY, read-only. */
  feedback?: string;
}
```

- [ ] **Step 1: Write the failing tests**

Add to `coach/test/generateFeedback.test.ts`, using the helpers that file already imports — `fakeClient`, `toolUseResponse`, `makeToolInput`, and the `base = { diff: makeDiff(), skill: makeSkill() }` constant it already declares. Do not introduce a second fake-client shape.

The expected severities below are not invented; they fall out of `makeDiff()`, which is a realistic basketball diff:

| phase | worst out-of-band metric | delta | band width | severity |
|---|---|---|---|---|
| `setup` | `elbowAngle` | -10.6 | 10 (80-90) | `major` |
| `dip` | none (`kneeBend` in band) | — | — | `good` |
| `release` | `elbowFlare` | 10 | 4 (0-4) | `major` |
| `followThrough` | `followThroughHold` | -0.3 | 0 (0.4-0.4) | `minor`, capped by the degenerate band |

```ts
/** One phase entry in the widened tool-input shape. */
function phase(over: Record<string, unknown>) {
  return { headline: 'h', observation: 'o', whyItMatters: 'w', correction: 'c', priorityJoint: 'elbow', ...over };
}

function respondWith(phases: Array<Record<string, unknown>>) {
  return fakeClient(toolUseResponse({ ...makeToolInput(), phases }));
}

it('returns the widened per-phase shape', async () => {
  const result = await generateFeedback({ ...base, client: fakeClient(toolUseResponse(makeToolInput())) });
  const release = result.perPhaseFeedback.release!;
  expect(release.headline).toBeTruthy();
  expect(release.observation).toBeTruthy();
  expect(release.whyItMatters).toBeTruthy();
  expect(release.correction).toBeTruthy();
});

it('derives each phase severity from the diff, not from the model', async () => {
  const result = await generateFeedback({ ...base, client: fakeClient(toolUseResponse(makeToolInput())) });
  expect(result.perPhaseFeedback.setup!.severity).toBe('major');
  expect(result.perPhaseFeedback.dip!.severity).toBe('good');
  expect(result.perPhaseFeedback.release!.severity).toBe('major');
  // Zero-width band (one reference clip) - flagged, but capped at minor.
  expect(result.perPhaseFeedback.followThrough!.severity).toBe('minor');
});

it('forces a clean phase to good, keeps its observation, and nulls the rest', async () => {
  // `kneeBend` is in band, so `dip` is clean no matter what the model says
  // about it - there is nothing out of band to explain or correct, and no
  // flaw to circle.
  const client = respondWith([
    phase({ phase: 'dip', whyItMatters: 'model invented a mechanism', correction: 'and a fix', priorityJoint: 'knee' }),
  ]);
  const dip = (await generateFeedback({ ...base, client })).perPhaseFeedback.dip!;
  expect(dip.severity).toBe('good');
  expect(dip.observation).toBe('o');
  expect(dip.whyItMatters).toBeNull();
  expect(dip.correction).toBeNull();
  expect(dip.priorityJoint).toBeNull();
});

it('warns but keeps the response when a flagged phase returns a null mechanism', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const client = respondWith([phase({ phase: 'release', whyItMatters: null })]);
  const result = await generateFeedback({ ...base, client });
  expect(result.source).toBe('claude');
  expect(result.perPhaseFeedback.release!.headline).toBe('h');
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('release'));
  warn.mockRestore();
});
```

Add to `coach/test/prompt.test.ts`, using that file's existing imports plus `makeDiff`/`makeSkill` and `groupDiffByPhase`:

```ts
it('gives the model the authored mechanism copy for every metric', () => {
  const skill = makeSkill();
  const payload = buildUserPayload(groupDiffByPhase(makeDiff(), skill.phaseOrder), skill, null) as any;
  for (const phase of payload.measured_diffs) {
    for (const metric of phase.metrics) {
      expect(metric.why_it_matters).toBeTruthy();
    }
  }
});

it('tells the model it may not assert a mechanism absent from that copy', () => {
  expect(buildSystemPrompt(makeSkill())).toMatch(/may not assert a mechanism/i);
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test --workspace coach`
Expected: FAIL — `release.headline` is undefined, `metric.why_it_matters` is undefined.

- [ ] **Step 3: Widen `PhaseFeedback`**

Replace the `PhaseFeedback` interface in `coach/src/types.ts` with the block in this task's Interfaces section, carrying these doc comments:

```ts
export interface PhaseFeedback {
  /** Derived from the diff by severityForPhase, never from the model - see
   * severity.ts for why. */
  severity: Severity;
  /** One short verdict line, e.g. "Hips thrusting toward the ball". */
  headline: string;
  /** What the measurements show. Present on EVERY phase: on a clean one this
   * is the reinforcing line ("all three landed inside the reference range"),
   * which is why it is not nullable alongside the two below. */
  observation: string;
  /** Mechanism, grounded in the skill file's authored MetricDecl.whyItMatters.
   * Null on a clean phase - there is nothing to explain. */
  whyItMatters: string | null;
  /** What the fix should feel like. Null on a clean phase - nothing to fix. */
  correction: string | null;
  /** Side-agnostic joint the feedback centers on - rendering resolves
   * left/right via the clip's own laterality resolution. Null on a clean
   * phase, and always null on fallback output (see fallback.ts). */
  priorityJoint: Joint | null;
  /** LEGACY. Every coach_output row written before 2026-09-10 carries this
   * and none of the fields above; nothing writes it any more. The app renders
   * it only when `observation` is absent. Do not remove while such rows can
   * still appear in a history list. */
  feedback?: string;
}
```

- [ ] **Step 4: Widen the tool schema**

In `coach/src/schema.ts`, replace the `phases.items.properties` object and its `required` array:

```ts
            properties: {
              phase: { type: 'string', enum: phases },
              headline: { type: 'string' },
              observation: { type: 'string' },
              // Nullable, not omitted: `strict: true` requires every declared
              // property to be present, so null is how the model says "this
              // phase is clean and has nothing to explain or correct".
              whyItMatters: { anyOf: [{ type: 'string' }, { type: 'null' }] },
              correction: { anyOf: [{ type: 'string' }, { type: 'null' }] },
              priorityJoint: {
                anyOf: [{ type: 'string', enum: JOINTS }, { type: 'null' }],
              },
            },
            required: ['phase', 'headline', 'observation', 'whyItMatters', 'correction', 'priorityJoint'],
```

Note what is NOT here: `severity`. It is not asked of the model at all, because it is computed. Add that as a comment above `properties`:

```ts
          // `severity` is deliberately absent: it is computed from the diff in
          // parseResult (see severity.ts), not asked of the model. Asking would
          // invite an answer that contradicts the metric rows rendered directly
          // beneath it on the results card.
```

- [ ] **Step 5: Update the prompt**

In `coach/src/prompt.ts`, replace the "Coaching style" per-phase bullet with:

```
Coaching style:
- headline: one short line naming what this phase shows, e.g. "Hips thrusting toward the ball" or "Consistent through address". No numbers, no punctuation at the end.
- observation: 1-2 sentences on what the measurements show. Cite the measured value against the reference when a metric is out of band. On a phase where everything is within the reference band, say so briefly and positively - reinforcement matters - and set whyItMatters and correction to null.
- whyItMatters: 1-2 sentences on what this does to the movement. Ground it in the why_it_matters text supplied for that phase's out-of-band metrics: you may combine and rephrase across them, and you may not assert a mechanism absent from them. Null when the phase is fully in band.
- correction: 1-2 sentences on what the fix should feel like, in the second person. Null when the phase is fully in band.
```

Leave the `priorityJoint`, `drillNames`, `overallFeedback` and `progressNote` bullets as they are.

In `buildUserPayload`, add one key to the per-metric object, after `label`:

```ts
          why_it_matters: info.whyItMatters,
```

- [ ] **Step 6: Apply the clamp in `parseResult`**

`parseResult` currently takes `(input, skill, priorFlaws)`. It needs the grouped diffs to compute severity, so add a fourth parameter and pass `grouped` from `requestCoaching`.

```ts
function parseResult(
  input: Record<string, unknown>,
  skill: SkillConfig,
  priorFlaws: string[] | null,
  grouped: PhaseDiffGroup[],
): CoachOutput {
```

At the call site in `requestCoaching`:

```ts
  return parseResult(block.input as Record<string, unknown>, opts.skill, priorFlaws, grouped);
```

Replace the `rawPhases` loop with:

```ts
  const rawPhases = input.phases as Array<{
    phase: Phase; headline: string; observation: string;
    whyItMatters: string | null; correction: string | null; priorityJoint: string | null;
  }>;
  if (!Array.isArray(rawPhases)) {
    throw new Error('coach tool input missing phases array');
  }

  const diffsByPhase = new Map(grouped.map((g) => [g.phase, g.diffs]));
  const perPhaseFeedback: Partial<Record<Phase, PhaseFeedback>> = {};
  for (const p of rawPhases) {
    const severity = severityForPhase(diffsByPhase.get(p.phase) ?? []);
    // A clean phase has nothing to explain and nothing to correct, whatever
    // the model returned - and its callout circle must not be drawn either.
    const clean = severity === 'good';
    if (!clean && (p.whyItMatters === null || p.correction === null)) {
      // Warned, not thrown: throwing here degrades an otherwise-good response
      // to deterministic threshold text over one missing paragraph, which is
      // worse output for the athlete than a block rendering two beats.
      console.warn(
        `[coach] phase "${p.phase}" is out of band but returned a null ` +
          `${p.whyItMatters === null ? 'whyItMatters' : 'correction'} - rendering without it`,
      );
    }
    perPhaseFeedback[p.phase] = {
      severity,
      headline: p.headline,
      observation: p.observation,
      whyItMatters: clean ? null : p.whyItMatters,
      correction: clean ? null : p.correction,
      priorityJoint: clean ? null : (p.priorityJoint as PhaseFeedback['priorityJoint']),
    };
  }
```

Import `severityForPhase` at the top of `coach/src/index.ts`.

- [ ] **Step 7: Widen the shared tool-input fixture**

`makeToolInput()` in `coach/test/fixtures.ts` emits the retired `feedback` key on each phase, so every test that builds a response from it feeds `parseResult` a shape the new schema does not describe. Replace its `phases` array:

```ts
    phases: [
      { phase: 'setup', headline: 'Elbow starts too closed', observation: 'Elbow at 74° vs a reference 85°.',
        whyItMatters: 'There is no room left to extend through the ball.', correction: 'Let the elbow open under the ball.', priorityJoint: 'elbow' },
      { phase: 'dip', headline: 'Consistent here', observation: 'Knee bend landed inside the reference range.',
        whyItMatters: null, correction: null, priorityJoint: null },
      { phase: 'release', headline: 'Elbow flares at release', observation: 'Elbow flare 12° vs a reference 2°.',
        whyItMatters: 'The ball leaves across the target line rather than along it.', correction: 'Finish with the forearm stacked over the elbow.', priorityJoint: 'elbow' },
      { phase: 'followThrough', headline: 'Hand drops early', observation: 'Hold measured 0.1s against a reference 0.4s.',
        whyItMatters: 'A hand that drops early usually means the release was steered.', correction: 'Hold the finish until the ball lands.', priorityJoint: 'wrist' },
    ],
```

- [ ] **Step 8: Update the stub client**

In `coach/src/stubClient.ts`, the canned tool input must satisfy the new schema — every phase object needs `headline`, `observation`, `whyItMatters`, `correction`, `priorityJoint`. Keep the existing behaviour of returning one entry per phase in `phaseOrder`; just widen each entry. The stub is what `COACH_STUB=1` serves, so a stub that no longer matches the schema silently breaks the free local loop.

- [ ] **Step 9: Extend the real-clip golf assertion**

`coach/test/golfCoaching.test.ts` already asserts against a real golf diff. Extend its existing assertions rather than adding a synthetic case:

```ts
    expect(out.perPhaseFeedback.impact!.headline).toBeTruthy();
    expect(out.perPhaseFeedback.impact!.whyItMatters).toContain('hips');
    expect(out.perPhaseFeedback.impact!.severity).toBe('major');
    // `finish` is detected but measures nothing (finishHold deferred), so it
    // has no diffs at all and must come back clean rather than undefined.
    expect(out.perPhaseFeedback.finish?.severity ?? 'good').toBe('good');
```

- [ ] **Step 10: Run the tests**

Run: `npm test --workspace coach`
Expected: PASS. `fallback.test.ts` will still fail — Task 4 fixes it.

- [ ] **Step 11: Commit**

```bash
git add coach/src/
git commit -m "feat(coach): structured per-phase feedback grounded in authored copy

Verdict headline, observation, mechanism and correction per phase, with
severity computed from the diff rather than requested from the model."
```

---

### Task 4: Deterministic fallback produces the widened shape

The fallback is what every athlete sees when the API is down or a call is refused. It must fill the same fields without a model.

**Files:**
- Modify: `coach/src/fallback.ts`
- Test: `coach/test/fallback.test.ts`

**Interfaces:**
- Consumes: `severityForPhase` (Task 2), `MetricInfo.whyItMatters` (Task 1), the widened `PhaseFeedback` (Task 3).
- Produces: nothing new.

- [ ] **Step 1: Write the failing test**

Replace the per-phase assertions in `coach/test/fallback.test.ts`:

```ts
it('fills every widened field without a model call', () => {
  const result = fallbackCoaching(GROUPED, SKILL);
  const release = result.perPhaseFeedback.release!;
  expect(release.severity).toBe('major');
  expect(release.headline).toContain('Elbow extension');
  expect(release.observation).toContain('158');
  expect(release.whyItMatters).toBe(metricInfoFor(SKILL, 'releaseElbowExtension').whyItMatters);
  expect(release.correction).toBeTruthy();
  expect(release.priorityJoint).toBeNull();
});

it('keeps a clean phase reinforcing and nulls its mechanism and correction', () => {
  const result = fallbackCoaching(GROUPED, SKILL);
  const dip = result.perPhaseFeedback.dip!;
  expect(dip.severity).toBe('good');
  expect(dip.observation).toMatch(/within the reference range/i);
  expect(dip.whyItMatters).toBeNull();
  expect(dip.correction).toBeNull();
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test --workspace coach -- fallback`
Expected: FAIL — `release.severity` is undefined.

- [ ] **Step 3: Rewrite the per-phase body of `fallbackCoaching`**

Replace the **entire body of the `for (const group of grouped)` loop after the `flagged.push(...)` line** — not only the two `perPhaseFeedback[group.phase] = {...}` assignments. The block below re-declares `worst`, `info` and `direction`, which already exist in that loop; replacing only the assignments would leave duplicate declarations. Keep the `const outOfBand = ...` and `flagged.push(...)` lines above it exactly as they are.

```ts
    const severity = severityForPhase(group.diffs);

    if (severity === 'good') {
      perPhaseFeedback[group.phase] = {
        severity,
        headline: 'Consistent here',
        observation: 'All measurements here are within the reference range — keep this part of your motion consistent.',
        whyItMatters: null,
        correction: null,
        priorityJoint: null,
      };
      continue;
    }

    // Lead with the largest absolute deviation from the reference mean.
    const worst = outOfBand.reduce((a, b) =>
      Math.abs(b.diff.deltaFromMean) > Math.abs(a.diff.deltaFromMean) ? b : a,
    );
    const info = metricInfoFor(skill, worst.name);
    const direction = worst.diff.deltaFromMean > 0 ? 'above' : 'below';
    perPhaseFeedback[group.phase] = {
      severity,
      headline: `${info.label} is ${direction} the reference`,
      observation:
        `${info.label} measured ${formatValue(worst.diff.userValue, info.unit)}, ` +
        `${direction} the reference of ${formatValue(worst.diff.referenceMean, info.unit)}.`,
      // Quoted verbatim, never paraphrased: there is no model here to combine
      // across metrics, and inventing a mechanism is exactly what the authored
      // copy exists to prevent.
      whyItMatters: info.whyItMatters,
      correction: `Work on bringing ${info.label.toLowerCase()} toward the reference on your next attempts.`,
      priorityJoint: null,
    };
```

Import `severityForPhase` at the top of the file.

- [ ] **Step 4: Run the tests**

Run: `npm test --workspace coach`
Expected: PASS, the whole `coach` suite.

- [ ] **Step 5: Commit**

```bash
git add coach/src/fallback.ts coach/test/fallback.test.ts
git commit -m "feat(coach): fallback fills the widened phase shape

Quotes the skill file's authored whyItMatters verbatim so no-model output
still explains itself."
```

---

### Task 5: `derivePriorFlaws` stops reading a field nothing writes

Three deliberate copies read `perPhaseFeedback[phase].feedback`. Once Task 3 lands, all three collect `undefined` and the next session's `progressNote` is grounded in nothing — silently, because each casts through `as` and nothing throws.

**Files:**
- Modify: `workers/src/evaluateJob.ts:13-18`
- Modify: `scripts/analyzeAttempt.ts:87-94`
- Modify: `devtools/review/server.ts:72-79`
- Test: `workers/test/coachWorker.test.ts`

**Interfaces:**
- Consumes: the widened `PhaseFeedback` (Task 3).
- Produces: nothing new.

- [ ] **Step 1: Write the failing test**

Add to `workers/test/coachWorker.test.ts`:

```ts
it('derives prior flaws from headline, falling back to a legacy feedback string', () => {
  const modern = { release: { headline: 'Elbow flares', priorityJoint: 'elbow', feedback: undefined } };
  const legacy = { release: { feedback: 'elbow flares out', priorityJoint: 'elbow' } };
  expect(derivePriorFlaws({ coach_output: { perPhaseFeedback: modern } } as any)).toEqual(['Elbow flares']);
  expect(derivePriorFlaws({ coach_output: { perPhaseFeedback: legacy } } as any)).toEqual(['elbow flares out']);
});
```

Export `derivePriorFlaws` from `workers/src/evaluateJob.ts` so the test can reach it.

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test --workspace workers`
Expected: FAIL — `derivePriorFlaws` is not exported, then returns `[undefined]` for the modern row.

- [ ] **Step 3: Update all three copies identically**

```ts
export function derivePriorFlaws(previous: AttemptEvaluationRow | null): string[] | null {
  if (!previous) return null;
  // `headline` replaced `feedback` on 2026-09-10. `?? p.feedback` is what keeps
  // a previous session written before that from silently contributing nothing:
  // this object is cast through `as`, so a missing field is undefined rather
  // than an error, and progressNote would be grounded in nothing at all.
  const phases = previous.coach_output.perPhaseFeedback as Partial<
    Record<Phase, { headline?: string; feedback?: string; priorityJoint: string | null }>
  >;
  const flaws = Object.values(phases)
    .filter((p) => p && p.priorityJoint !== null)
    .map((p) => p!.headline ?? p!.feedback)
    .filter((text): text is string => typeof text === 'string' && text.length > 0);
  return flaws.length ? flaws : null;
}
```

Apply the same body in all three files. They are deliberate copies (each file's own comment says so, because `analyzeAttempt.ts` runs `main()` at module scope and cannot be imported from); keep them identical.

- [ ] **Step 4: Run the tests**

Run: `npm test --workspace workers`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add workers/src/evaluateJob.ts scripts/analyzeAttempt.ts devtools/review/server.ts workers/test/coachWorker.test.ts
git commit -m "fix: derive prior flaws from headline, not the retired feedback field

All three copies would have collected undefined once feedback stopped
being written, grounding the next progressNote in nothing."
```

---

### Task 6: Severity-coloured callout

**Files:**
- Modify: `pipeline/src/overlay.ts` (`OVERLAY_STYLE`, `buildOverlayPlan`)
- Modify: `app/lib/api.ts` (types only — see Step 0)
- Modify: `app/lib/overlayRender.ts`, `app/lib/renderCallout.ts`
- Test: `pipeline/test/overlay.test.ts`, `app/lib/renderCallout.test.ts`

**Interfaces:**
- Consumes: `Severity` (Task 2).
- Produces: `buildOverlayPlan(imageLandmarks, side, priorityJoint, calloutColor?)`; `renderPhaseOverlays(attemptId, phases, side, priorityJointFor, calloutColorFor?)`; the widened `PhaseFeedback` in `app/lib/api.ts`.

- [ ] **Step 0: Widen the app's own coach types**

Step 5 reads `perPhaseFeedback[phase]?.severity` in `app/lib/renderCallout.ts`, so `app/lib/api.ts` must carry the widened shape before this task can typecheck. Add there — mirroring `coach/src/types.ts` from Tasks 2-3, declared rather than imported because `app/` must not depend on `coach`:

```ts
/** Mirrors coach/src/types.ts's Severity. Declared here rather than imported
 * because `app/` must not depend on `coach` - same reason PhaseFeedback and
 * MetricDiff are re-declared in this file. */
export type Severity = 'good' | 'minor' | 'major';

export interface PhaseFeedback {
  severity: Severity;
  headline: string;
  observation: string;
  whyItMatters: string | null;
  correction: string | null;
  priorityJoint: string | null;
  /** LEGACY, read-only - see coach/src/types.ts. Rendered only when
   * `observation` is absent. */
  feedback?: string;
}
```

and widen `CoachOutput['source']` to `'claude' | 'fallback' | 'stub'` — it is currently missing `'stub'`, which the stub path already writes.

Existing test files that build a `CoachOutput` literal (`app/components/comparison.test.tsx`, `app/components/CalloutRenderer.test.ts`, `app/lib/renderCallout.test.ts`, `scripts/test/rlsIsolation.test.ts`) need their `perPhaseFeedback` entries widened to match. `getReferenceFrames` and its cache are NOT part of this step; they arrive in Task 9.

- [ ] **Step 1: Write the failing test**

Add to `pipeline/test/overlay.test.ts`:

Use `firstDetectedImageFrame()`, the helper that file already defines over the real
`real-clip-free-throw-right.json` fixture. There is no `LANDMARKS` constant, and a real frame is
what the repo's own testing rule asks for.

```ts
it('draws the callout in the supplied colour', () => {
  const plan = buildOverlayPlan(firstDetectedImageFrame(), 'right', 'elbow', '#FFB020');
  expect(plan.circles[0].color).toBe('#FFB020');
});

it('defaults the callout to flag red when no colour is supplied', () => {
  const plan = buildOverlayPlan(firstDetectedImageFrame(), 'right', 'elbow');
  expect(plan.circles[0].color).toBe(OVERLAY_STYLE.flag);
});

it('still throws on a joint it cannot place, colour or not', () => {
  expect(() => buildOverlayPlan(firstDetectedImageFrame(), 'right', 'earlobe', '#FFB020'))
    .toThrow(/JOINT_TO_LANDMARKS/);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test --workspace pipeline -- overlay`
Expected: FAIL — the first test gets `OVERLAY_STYLE.flag`.

- [ ] **Step 3: Add the amber token**

In `OVERLAY_STYLE`, beside `flag`:

```ts
  flag: '#FF6B4A',
  // A 'minor' callout - out of band, but inside one band width of the mean.
  // Same ring, lower alarm: an athlete who sees the same red on a 2-degree
  // miss and a 20-degree one learns to read neither.
  flagMinor: '#FFB020',
```

- [ ] **Step 4: Thread the colour through `buildOverlayPlan`**

```ts
export function buildOverlayPlan(
  imageLandmarks: Landmark[],
  side: Side,
  priorityJoint: string | null,
  calloutColor: string = OVERLAY_STYLE.flag,
): OverlayPlan {
```

and in the circle push, `color: calloutColor`.

No rasterizer changes are needed. `OverlayCircle` already carries its own `color`, and both rasterizers (`scripts/renderAnnotatedFrame.ts` and `app/modules/pose-extractor/ios/OverlayRenderer.swift`) read it from the plan rather than deciding it — that is the whole point of the plan being renderer-agnostic.

- [ ] **Step 5: Thread it through the app's render path**

In `app/lib/overlayRender.ts`, add a fifth parameter and pass it down:

```ts
export async function renderPhaseOverlays(
  attemptId: string,
  phases: Record<Phase, PhaseOverlayInput>,
  side: Side,
  priorityJointFor: (phase: Phase) => string | null,
  calloutColorFor: (phase: Phase) => string | undefined = () => undefined,
): Promise<Partial<Record<Phase, string>>> {
```

```ts
      const plan = buildOverlayPlan(landmarks, side, priorityJointFor(phase), calloutColorFor(phase));
```

In `app/lib/renderCallout.ts`, supply it from the coach output:

```ts
  const rendered = await renderPhaseOverlays(
    attemptId,
    pending.phases,
    pending.side,
    (phase) => coachOutput.perPhaseFeedback[phase]?.priorityJoint ?? null,
    (phase) => (coachOutput.perPhaseFeedback[phase]?.severity === 'minor' ? OVERLAY_STYLE.flagMinor : undefined),
  );
```

`OVERLAY_STYLE` is a value import from `pipeline`, which `overlayRender.ts` already does — importing it in `renderCallout.ts` is consistent with that, not a new dependency.

- [ ] **Step 6: Run the tests**

Run: `npm test --workspace pipeline && npm test --workspace app`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add pipeline/src/overlay.ts pipeline/test/overlay.test.ts app/lib/api.ts app/lib/overlayRender.ts app/lib/renderCallout.ts app/components/comparison.test.tsx app/components/CalloutRenderer.test.ts app/lib/renderCallout.test.ts scripts/test/rlsIsolation.test.ts
git commit -m "feat(pipeline): colour the flaw callout by severity

Same red on a 2-degree miss and a 20-degree one teaches an athlete to
read neither."
```

---

### Task 7: `projectLandmark`

The pure function the reference ring needs: a normalized point into the letterboxed box `contentFit="contain"` actually paints. Tested on its own, with no render involved.

**Files:**
- Create: `pipeline/src/project.ts`
- Modify: `pipeline/src/index.ts`
- Test: `pipeline/test/project.test.ts`

**Interfaces:**
- Consumes: nothing.
- Produces: `export function projectLandmark(point: readonly [number, number], container: { width: number; height: number }, imageAspect: number): { x: number; y: number }` — `x`/`y` in container-relative pixels.

- [ ] **Step 1: Write the failing test**

Create `pipeline/test/project.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { projectLandmark } from '../src/project';

describe('projectLandmark', () => {
  it('maps the centre to the centre when the aspects match', () => {
    // container 200x100 is aspect 2; image aspect 2 fills it exactly.
    expect(projectLandmark([0.5, 0.5], { width: 200, height: 100 }, 2)).toEqual({ x: 100, y: 50 });
  });

  it('letterboxes vertically when the image is wider than the container', () => {
    // image aspect 2 inside a 100x100 box paints 100x50, offset 25 from the top.
    expect(projectLandmark([0, 0], { width: 100, height: 100 }, 2)).toEqual({ x: 0, y: 25 });
    expect(projectLandmark([1, 1], { width: 100, height: 100 }, 2)).toEqual({ x: 100, y: 75 });
  });

  it('pillarboxes horizontally when the image is taller than the container', () => {
    // image aspect 0.5 inside a 100x100 box paints 50x100, offset 25 from the left.
    expect(projectLandmark([0, 0], { width: 100, height: 100 }, 0.5)).toEqual({ x: 25, y: 0 });
    expect(projectLandmark([1, 1], { width: 100, height: 100 }, 0.5)).toEqual({ x: 75, y: 100 });
  });

  it('returns the origin for a zero-size container rather than NaN', () => {
    // onLayout fires with 0x0 on the first pass; NaN here would position the
    // ring off-screen with no error anywhere.
    expect(projectLandmark([0.5, 0.5], { width: 0, height: 0 }, 2)).toEqual({ x: 0, y: 0 });
  });

  it('returns the origin for a non-finite aspect rather than NaN', () => {
    expect(projectLandmark([0.5, 0.5], { width: 100, height: 100 }, 0)).toEqual({ x: 0, y: 0 });
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test --workspace pipeline -- project`
Expected: FAIL — `Cannot find module '../src/project'`.

- [ ] **Step 3: Write the implementation**

Create `pipeline/src/project.ts`:

```ts
/**
 * A normalized [0,1] landmark into the pixel box an aspect-preserving,
 * fully-contained image actually paints inside a container.
 *
 * This is the counterpart to the overlay plan's own coordinate contract:
 * plan points are normalized so each rasterizer multiplies by its own
 * image's dimensions (see overlay.ts). Here the "rasterizer" is React
 * positioning a view over an <Image contentFit="contain">, which letterboxes
 * or pillarboxes rather than filling - so multiplying by the container's
 * dimensions would land the point in the wrong place on every clip whose
 * aspect differs from its container's.
 *
 * Returns the origin rather than NaN for a degenerate container or aspect:
 * onLayout legitimately fires once at 0x0 before layout settles, and a NaN
 * would position a ring off-screen with nothing logged anywhere.
 */
export function projectLandmark(
  point: readonly [number, number],
  container: { width: number; height: number },
  imageAspect: number,
): { x: number; y: number } {
  const { width, height } = container;
  if (!(width > 0) || !(height > 0) || !Number.isFinite(imageAspect) || !(imageAspect > 0)) {
    return { x: 0, y: 0 };
  }
  const containerAspect = width / height;
  // Wider than the container: full width, letterboxed top and bottom.
  const painted = imageAspect > containerAspect
    ? { width, height: width / imageAspect }
    : { width: height * imageAspect, height };
  return {
    x: (width - painted.width) / 2 + point[0] * painted.width,
    y: (height - painted.height) / 2 + point[1] * painted.height,
  };
}
```

- [ ] **Step 4: Export it**

In `pipeline/src/index.ts`, alongside the other re-exports:

```ts
export { projectLandmark } from './project';
```

- [ ] **Step 5: Run the tests**

Run: `npm test --workspace pipeline`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add pipeline/src/project.ts pipeline/src/index.ts pipeline/test/project.test.ts
git commit -m "feat(pipeline): project a normalized landmark into a contained image box"
```

---

### Task 8: `GET /v1/skills/:id/reference-frames`

**Files:**
- Create: `api/src/routes/referenceFrames.ts`
- Modify: `api/src/routes/skills.ts` (register from the existing `registerSkillRoutes`)
- Test: `api/test/referenceFrames.test.ts`

**Interfaces:**
- Consumes: `SupabaseStore.getPrimaryReferenceClip`, `SupabaseStore.getLatestPoseExtraction`.
- Produces: response body `{ side: 'left' | 'right'; frames: Record<string, Array<[number, number]>> }`.

- [ ] **Step 1: Write the failing test**

Create `api/test/referenceFrames.test.ts`, following the fake-store pattern the existing `api` tests already use:

```ts
it('serves one [x, y] pair per landmark for each key frame', async () => {
  const res = await app.inject({ method: 'GET', url: '/v1/skills/golf-iron-swing/reference-frames' });
  expect(res.statusCode).toBe(200);
  const body = res.json();
  expect(body.side).toBe('right');
  expect(Object.keys(body.frames).sort()).toEqual(['address', 'impact', 'top']);
  expect(body.frames.impact[0]).toHaveLength(2);
});

it('does not convert coordinates, which are already normalized', async () => {
  const res = await app.inject({ method: 'GET', url: '/v1/skills/golf-iron-swing/reference-frames' });
  for (const frame of Object.values(res.json().frames) as Array<Array<[number, number]>>) {
    for (const [x, y] of frame) {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThanOrEqual(1);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(y).toBeLessThanOrEqual(1);
    }
  }
});

it('404s for an unknown skill', async () => {
  const res = await app.inject({ method: 'GET', url: '/v1/skills/not-a-skill/reference-frames' });
  expect(res.statusCode).toBe(404);
});

it('404s for a skill with no primary reference clip', async () => {
  const res = await app.inject({ method: 'GET', url: '/v1/skills/tennis-groundstroke/reference-frames' });
  expect(res.statusCode).toBe(404);
});

it('reads the 2.73 MB row once and serves later requests from the memo', async () => {
  await app.inject({ method: 'GET', url: '/v1/skills/golf-iron-swing/reference-frames' });
  await app.inject({ method: 'GET', url: '/v1/skills/golf-iron-swing/reference-frames' });
  expect(store.getLatestPoseExtraction).toHaveBeenCalledTimes(1);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test --workspace api`
Expected: FAIL — 404 on every request, the route does not exist.

- [ ] **Step 3: Write the route**

Create `api/src/routes/referenceFrames.ts`:

```ts
import type { FastifyInstance } from 'fastify';
import type { SupabaseStore } from 'supabase-client';
import { listSkillIds } from 'skill-registry';

export interface ReferenceFrames {
  side: string;
  /** Phase to that key frame's landmarks, as [x, y] pairs. Already
   * normalized to [0,1] - see pipeline/src/types.ts. Never converted here. */
  frames: Record<string, Array<[number, number]>>;
}

/**
 * The primary reference clip's key-frame landmarks, so the app can draw a
 * matching callout ring over the reference still beside the athlete's own.
 *
 * Memoised by extraction id, and that is not an optimisation - it is what
 * makes the route affordable. `POSE_EXTRACTION_SUMMARY_COLUMNS` excludes
 * `landmarks` because a full pose_extractions row is 2.73 MB, so there is no
 * cheap read of this data; `getLatestPoseExtraction` pulls the whole thing.
 * The primary reference clip is the same clip for every attempt of a skill
 * (getPrimaryReferenceClip), so one cold read per skill per process serves
 * every request after it from a ~2 KB projection.
 *
 * Never evicted on purpose: the map holds one small entry per skill, and a
 * reference clip changing means a redeploy anyway (references are ingested
 * offline, not at runtime).
 */
const memo = new Map<string, ReferenceFrames>();

export function registerReferenceFrameRoutes(app: FastifyInstance, store: SupabaseStore): void {
  app.get<{ Params: { id: string } }>('/v1/skills/:id/reference-frames', async (req, reply) => {
    const skill = req.params.id;
    if (!listSkillIds().includes(skill)) return reply.code(404).send({ error: 'no such skill' });

    const clip = await store.getPrimaryReferenceClip(skill);
    if (!clip) return reply.code(404).send({ error: 'no reference clip for this skill' });

    const cached = memo.get(clip.id);
    if (cached) return reply.send(cached);

    const extraction = await store.getLatestPoseExtraction(clip.id);
    if (!extraction) return reply.code(404).send({ error: 'no extraction for this skill reference clip' });

    const frames: ReferenceFrames['frames'] = {};
    for (const [phase, frameIndex] of Object.entries(extraction.key_frames as Record<string, number>)) {
      const image = extraction.landmarks[frameIndex]?.image;
      // A key frame whose landmarks are missing is skipped, not defaulted:
      // a ring drawn at [0,0] would sit in the corner of the reference still
      // looking exactly like a real callout.
      if (!image) {
        app.log.warn(`reference-frames: ${skill} phase "${phase}" has no image landmarks at frame ${frameIndex}`);
        continue;
      }
      frames[phase] = image.map(([x, y]) => [x, y] as [number, number]);
    }

    const body: ReferenceFrames = { side: extraction.shooting_side, frames };
    memo.set(clip.id, body);
    return reply.send(body);
  });
}

/** Test seam only - the memo is process-lifetime by design. */
export function clearReferenceFrameMemo(): void {
  memo.clear();
}
```

- [ ] **Step 4: Register it**

In `api/src/routes/skills.ts`, at the end of `registerSkillRoutes`:

```ts
  registerReferenceFrameRoutes(app, store);
```

with the matching import. Registering from inside `registerSkillRoutes` rather than from `server.ts` keeps every `/v1/skills/*` route reachable from one place.

Call `clearReferenceFrameMemo()` in the test file's `beforeEach`, or the memo leaks between cases and the call-count assertion passes for the wrong reason.

- [ ] **Step 5: Run the tests**

Run: `npm test --workspace api`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add api/src/routes/referenceFrames.ts api/src/routes/skills.ts api/test/referenceFrames.test.ts
git commit -m "feat(api): serve the reference clip's key-frame landmarks

Memoised by extraction id: the full pose_extractions row is 2.73 MB and
the projection the app needs is ~2 KB."
```

---

### Task 9: App client, caption, and severity styling

The three small `app/` units the phase block needs, before the component that composes them.

**Files:**
- Modify: `app/lib/api.ts` (`getReferenceFrames` only — the coach types were widened in Task 6 Step 0)
- Create: `app/lib/calloutCaption.ts`
- Create: `app/lib/severityStyle.ts`
- Modify: `app/theme.ts`
- Test: `app/lib/calloutCaption.test.ts`, `app/lib/api.test.ts`

**Interfaces:**
- Consumes: Task 8's response body.
- Produces:
  - `getReferenceFrames(skill: string): Promise<ReferenceFrames | null>`
  - `calloutCaption(joint: string | null, side: string | null): string | null`
  - `severityStyle(severity: Severity): { label: string; color: string; background: string }`

- [ ] **Step 1: Write the failing test**

Create `app/lib/calloutCaption.test.ts`:

```ts
import { describe, expect, it } from 'vitest';
import { calloutCaption } from './calloutCaption';

describe('calloutCaption', () => {
  it('names the circled joint and the side it was resolved to', () => {
    expect(calloutCaption('hip', 'right')).toBe('Circled: your right hip');
  });

  it('returns null when no joint was flagged, so nothing is captioned', () => {
    expect(calloutCaption(null, 'right')).toBeNull();
  });

  it('omits the side when the clip has none rather than guessing one', () => {
    expect(calloutCaption('hip', null)).toBe('Circled: your hip');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test --workspace app -- calloutCaption`
Expected: FAIL — module not found.

- [ ] **Step 3: Write the three units**

`app/lib/calloutCaption.ts`:

```ts
/** The line under a phase's stills naming what the ring is around.
 *
 * The circle has been drawn since issue #44 and has never been labelled, so
 * an athlete sees a red ring with nothing saying whose joint it is or why it
 * is there. Null when no joint was flagged: a caption with no ring to
 * explain is worse than no caption. */
export function calloutCaption(joint: string | null, side: string | null): string | null {
  if (!joint) return null;
  return side ? `Circled: your ${side} ${joint}` : `Circled: your ${joint}`;
}
```

`app/lib/severityStyle.ts`:

```ts
import type { Severity } from './api';
import { colors } from '../theme';

/** One place deciding what a severity looks like, so the chip, the caption
 * and the callout ring cannot drift apart on the same phase. */
export function severityStyle(severity: Severity): { label: string; color: string; background: string } {
  switch (severity) {
    case 'good':
      return { label: 'On reference', color: colors.improved, background: colors.improvedSoft };
    case 'minor':
      return { label: 'Slightly off', color: colors.flagMinor, background: colors.flagMinorSoft };
    case 'major':
      return { label: 'Needs work', color: colors.flag, background: colors.flagSoft };
  }
}
```

In `app/theme.ts`, beside `flag` and `flagSoft`:

```ts
  flagMinor: '#B3730A',
  flagMinorSoft: '#FFF6E6',
```

`#B3730A` rather than `OVERLAY_STYLE.flagMinor`'s `#FFB020`: the overlay colour is stroked over photographic video and needs to be bright, while this one is text on a light panel and needs contrast against it. They are the same signal at two different jobs, which is why they are two tokens.

`PhaseFeedback`, `Severity` and `CoachOutput['source']` were already widened in `app/lib/api.ts` by Task 6 Step 0 — do not redo them. This task adds only the reference-frame client below.

```ts
export interface ReferenceFrames {
  side: string;
  frames: Record<string, Array<[number, number]>>;
}

// One skill's reference frames are identical for every attempt of that skill
// and never change at runtime (references are ingested offline), so this is
// fetched once per skill per app launch rather than once per attempt render.
const referenceFrameCache = new Map<string, Promise<ReferenceFrames | null>>();

/** Null rather than throwing: the reference ring is an enhancement to a card
 * that must still render without it. A skill with no reference extraction
 * 404s here and the phase block simply shows no ring on the reference side. */
export function getReferenceFrames(skill: string): Promise<ReferenceFrames | null> {
  const cached = referenceFrameCache.get(skill);
  if (cached) return cached;
  const pending = request<ReferenceFrames>(`/v1/skills/${encodeURIComponent(skill)}/reference-frames`)
    .catch((err) => {
      console.warn(`[api] could not load reference frames for ${skill}:`, err);
      // Dropped from the cache so a transient failure is retried on the next
      // mount rather than remembered as "this skill has none" for the session.
      referenceFrameCache.delete(skill);
      return null;
    });
  referenceFrameCache.set(skill, pending);
  return pending;
}
```

`request` is this file's own private fetch helper (`app/lib/api.ts:82`); `encodeURIComponent` matches `getSkillContent`'s call shape exactly.

Add a test seam for the cache, since Task 11's card-level fetch is mocked in most suites but the cache is module-level state that would otherwise leak between test files:

```ts
/** Test seam only - the cache is app-lifetime by design. */
export function clearReferenceFrameCache(): void {
  referenceFrameCache.clear();
}
```

- [ ] **Step 4: Run the tests**

Run: `npm test --workspace app`
Expected: PASS. Existing tests constructing a `CoachOutput` literal (`comparison.test.tsx`, `CalloutRenderer.test.ts`, `renderCallout.test.ts`, `scripts/test/rlsIsolation.test.ts`) need their `perPhaseFeedback` entries widened; update them to the new shape.

- [ ] **Step 5: Commit**

```bash
git add app/lib/api.ts app/lib/calloutCaption.ts app/lib/severityStyle.ts app/lib/calloutCaption.test.ts app/theme.ts
git commit -m "feat(app): reference-frame client, callout caption, severity styling"
```

---

### Task 10: `SeverityChip` and `PhaseBlock`

Where the coaching text finally reaches the screen. `AttemptComparisonCard` is already ~250 lines covering card chrome, phase iteration, stills and aspect math, and this roughly doubles what one phase renders.

**Files:**
- Create: `app/components/SeverityChip.tsx`
- Create: `app/components/PhaseBlock.tsx`
- Modify: `app/components/AttemptComparisonCard.tsx`
- Test: `app/components/PhaseBlock.test.tsx`

**Interfaces:**
- Consumes: `severityStyle`, `calloutCaption` (Task 9); `PhaseFeedback` (Task 3); `projectLandmark` (Task 7); `getReferenceFrames` (Task 9).
- Produces: `<PhaseBlock phase skillContent diffs feedback youUri coachUri referenceLandmarks side size wide />`.

`referenceLandmarks` and `side` are declared and threaded through in THIS task even though nothing reads them until Task 11 — the test above already passes them, and a prop added in one task and consumed in the next is cheaper than changing the signature twice. `referenceLandmarks` is `Array<[number, number]> | null`, `side` is `string | null`.

- [ ] **Step 1: Write the failing test**

Create `app/components/PhaseBlock.test.tsx`. This repo's `app/` tests run under jsdom with `@testing-library/react` over `react-native-web` — NOT React Native Testing Library — so copy `comparison.test.tsx`'s first three lines verbatim (the `// @vitest-environment jsdom` pragma, the `render`/`screen` import, and the `expo-image` mock) and assert through `screen`. There is no `.props` on anything here; these are DOM nodes.

```tsx
// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PhaseFeedback, SkillContent } from '../lib/api';
import PhaseBlock from './PhaseBlock';
import golf from '../../content/skills/golf-iron-swing.json';

vi.mock('expo-image', () => ({ Image: ({ source, accessibilityLabel }: { source: { uri: string }; accessibilityLabel: string }) => <img src={source.uri} alt={accessibilityLabel} /> }));
afterEach(cleanup);

const content = { ...golf, definition: golf } as unknown as SkillContent;
const diffs = [{ name: 'earlyExtension', diff: { phase: 'impact', userValue: 0.19, referenceMean: 0.04, referenceRange: [0.0, 0.08] as [number, number], deltaFromMean: 0.15, inBand: false } }];

function renderPhase(feedback: PhaseFeedback | undefined, over: Partial<React.ComponentProps<typeof PhaseBlock>> = {}) {
  return render(
    <PhaseBlock
      phase="impact" skillContent={content} diffs={diffs} feedback={feedback}
      youUri="/you.jpg" coachUri="/reference.jpg" referenceLandmarks={null}
      side="right" size="featured" wide={false} {...over}
    />,
  );
}

describe('PhaseBlock', () => {
  it('renders the verdict, headline and all three beats for a flagged phase', () => {
    renderPhase({ severity: 'major', headline: 'Hips thrusting toward the ball',
      observation: 'Your hips moved 0.19 torso-lengths.', whyItMatters: 'The spine has to stand up.',
      correction: 'Keep your rear pockets back.', priorityJoint: 'hip' });
    expect(screen.getByText('NEEDS WORK')).toBeTruthy();
    expect(screen.getByText('Hips thrusting toward the ball')).toBeTruthy();
    expect(screen.getByText(/torso-lengths/)).toBeTruthy();
    expect(screen.getByText(/stand up/)).toBeTruthy();
    expect(screen.getByText(/rear pockets/)).toBeTruthy();
    expect(screen.getByText('Circled: your right hip')).toBeTruthy();
  });

  it('renders a clean phase without empty mechanism or correction sections', () => {
    renderPhase({ severity: 'good', headline: 'Consistent here',
      observation: 'Everything landed inside the reference range.', whyItMatters: null,
      correction: null, priorityJoint: null });
    expect(screen.getByText('ON REFERENCE')).toBeTruthy();
    expect(screen.queryByText('WHY IT MATTERS')).toBeNull();
    expect(screen.queryByText('WHAT TO FEEL')).toBeNull();
    expect(screen.queryByText(/^Circled:/)).toBeNull();
  });

  it('renders a pre-2026-09-10 row through the legacy feedback branch', () => {
    // An absent `observation` is the discriminator - see PhaseFeedback.feedback.
    renderPhase({ feedback: 'Elbow flares out at release.', priorityJoint: 'elbow' } as unknown as PhaseFeedback);
    expect(screen.getByText('Elbow flares out at release.')).toBeTruthy();
  });

  it('shows the pending stand-in while coaching has not landed', () => {
    renderPhase(undefined, { diffs: undefined });
    expect(screen.getByText('Comparing to reference…')).toBeTruthy();
  });
});
```

The chip labels assert uppercase because `SeverityChip` applies `textTransform: 'uppercase'`, which react-native-web renders as real CSS — the accessible text node under jsdom is the transformed one. If that proves not to be the case on this version, assert the untransformed label instead; do not change the component to satisfy the test.

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test --workspace app -- PhaseBlock`
Expected: FAIL — module not found.

- [ ] **Step 3: Write `SeverityChip`**

```tsx
import { StyleSheet, Text, View } from 'react-native';
import { severityStyle, type Severity } from '../lib/severityStyle';
import { radii, spacing, type } from '../theme';

export default function SeverityChip({ severity }: { severity: Severity }) {
  const style = severityStyle(severity);
  return (
    <View style={[styles.chip, { backgroundColor: style.background }]}>
      <Text style={[styles.text, { color: style.color }]}>{style.label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  chip: { alignSelf: 'flex-start', borderRadius: radii.chip, paddingHorizontal: spacing.md, paddingVertical: spacing.xs },
  text: { ...type.label, fontSize: 11, letterSpacing: 0.4, textTransform: 'uppercase' },
});
```

- [ ] **Step 4: Write `PhaseBlock`**

Move the existing per-phase JSX out of `AttemptComparisonCard` (the `knownPhases.map` body, plus `PhaseStills`, `Still` and `PendingRow`) into `app/components/PhaseBlock.tsx`, then add above the metric rows:

```tsx
      {feedback && (
        <View style={styles.coaching}>
          {/* `observation` is the discriminator for the widened shape: every
              row written from 2026-09-10 has it, and no row written before
              does. See PhaseFeedback.feedback in coach/src/types.ts. */}
          {feedback.observation === undefined ? (
            <Text style={type.body}>{feedback.feedback}</Text>
          ) : (
            <>
              <Beat label="WHAT HAPPENED" text={feedback.observation} />
              <Beat label="WHY IT MATTERS" text={feedback.whyItMatters} />
              <Beat label="WHAT TO FEEL" text={feedback.correction} />
            </>
          )}
        </View>
      )}
```

with

```tsx
/** One labelled beat. Renders nothing at all for a null - a clean phase has
 * no mechanism and no correction, and an empty labelled section reads as a
 * loading failure rather than as "nothing to fix here". */
function Beat({ label, text }: { label: string; text: string | null }) {
  if (!text) return null;
  return (
    <View style={styles.beat}>
      <Text style={styles.beatLabel}>{label}</Text>
      <Text style={type.body}>{text}</Text>
    </View>
  );
}
```

The header becomes:

```tsx
      <View style={styles.phaseHeader}>
        <Text style={styles.phaseTitle}>{skillLabel(phase)}</Text>
        {feedback?.severity && <SeverityChip severity={feedback.severity} />}
      </View>
      {feedback?.headline && <Text style={styles.headline}>{feedback.headline}</Text>}
```

and the caption goes directly under the stills:

```tsx
      {caption && <Text style={styles.caption}>{caption}</Text>}
```

with `const caption = calloutCaption(feedback?.priorityJoint ?? null, side);`.

Styles to add:

```ts
  phaseHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm },
  headline: { ...type.headline, fontSize: 17, color: colors.chalk },
  caption: { ...type.label, fontSize: 12, color: colors.slate },
  coaching: { gap: spacing.md },
  beat: { gap: 2 },
  beatLabel: { ...type.label, fontSize: 10, letterSpacing: 0.6, color: colors.slate },
```

- [ ] **Step 5: Reduce `AttemptComparisonCard` to chrome and iteration**

It keeps the skill-mismatch guard, `diffsByPhase`, `measuresPhase`, the ribbon, the header, `overallFeedback`, `progressNote` and the drills, and renders `<PhaseBlock … />` per phase. Preserve every existing comment on the guards being moved or kept — they each record a real bug — and do not change the gating logic. This is a move, not a rewrite.

- [ ] **Step 6: Run the tests**

Run: `npm test --workspace app`
Expected: PASS, including the existing `comparison.test.tsx` unchanged in behaviour.

- [ ] **Step 7: Commit**

```bash
git add app/components/SeverityChip.tsx app/components/PhaseBlock.tsx app/components/PhaseBlock.test.tsx app/components/AttemptComparisonCard.tsx
git commit -m "feat(app): render per-phase coaching on the results card

The per-phase text has been written by every coach call since the coach
package shipped and discarded by the card every time."
```

---

### Task 11: The mirrored reference ring

**Files:**
- Create: `app/lib/referenceRing.ts`
- Modify: `app/components/PhaseBlock.tsx`
- Modify: `app/components/AttemptComparisonCard.tsx` (fetch once per card, pass down)
- Test: `app/lib/referenceRing.test.ts`, `app/components/PhaseBlock.test.tsx`

**Interfaces:**
- Consumes: `getReferenceFrames` (Task 9), `projectLandmark` (Task 7), `JOINT_TO_LANDMARKS` (`pipeline`).
- Produces: `referenceRingPosition(landmarks, joint, side, container, aspect): { left: number; top: number } | null`.

Every decision — is there a joint, can it be placed, which side, is the landmark present, where does it land — goes in the pure function. The component does nothing but render a circle at the returned offset or render nothing. That is the same split `latchAttemptId` and `resolvePending` already use in `CalloutRenderer.tsx`, and it is what makes the behaviour testable without a DOM.

- [ ] **Step 1: Write the failing test**

Create `app/lib/referenceRing.test.ts`:

```ts
import { describe, expect, it, vi } from 'vitest';
import { LEFT_HIP, RIGHT_HIP } from 'pipeline';
import { REFERENCE_RING_SIZE, referenceRingPosition } from './referenceRing';

const CONTAINER = { width: 200, height: 100 };
const ASPECT = 2; // matches the container, so no letterboxing

function landmarksWith(index: number, x: number, y: number): Array<[number, number]> {
  const all: Array<[number, number]> = Array.from({ length: 33 }, () => [0, 0]);
  all[index] = [x, y];
  return all;
}

describe('referenceRingPosition', () => {
  it('centres the ring on the joint, offset by half its own size', () => {
    const pos = referenceRingPosition(landmarksWith(RIGHT_HIP, 0.5, 0.5), 'hip', 'right', CONTAINER, ASPECT);
    expect(pos).toEqual({ left: 100 - REFERENCE_RING_SIZE / 2, top: 50 - REFERENCE_RING_SIZE / 2 });
  });

  it('resolves the left landmark for a left-sided clip', () => {
    const marks = landmarksWith(LEFT_HIP, 0.25, 0.5);
    expect(referenceRingPosition(marks, 'hip', 'left', CONTAINER, ASPECT)!.left)
      .toBe(50 - REFERENCE_RING_SIZE / 2);
  });

  it('returns null when no joint was flagged', () => {
    expect(referenceRingPosition(landmarksWith(RIGHT_HIP, 0.5, 0.5), null, 'right', CONTAINER, ASPECT)).toBeNull();
  });

  it('returns null when the landmarks were not loaded', () => {
    expect(referenceRingPosition(null, 'hip', 'right', CONTAINER, ASPECT)).toBeNull();
  });

  it('warns and returns null for a joint it cannot place, rather than throwing', () => {
    // buildOverlayPlan throws on this because it is the source of truth for
    // an overlay's contents. Here the reference still is already correct
    // without the ring, so a missing mapping must not take the card down.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(referenceRingPosition(landmarksWith(RIGHT_HIP, 0.5, 0.5), 'earlobe', 'right', CONTAINER, ASPECT)).toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('earlobe'));
    warn.mockRestore();
  });

  it('returns null when the landmark array is too short to hold that joint', () => {
    expect(referenceRingPosition([[0.5, 0.5]], 'hip', 'right', CONTAINER, ASPECT)).toBeNull();
  });
});
```

Add to `app/components/PhaseBlock.test.tsx`, asserting presence only — the geometry is covered above. `react-native-web` renders `testID` as `data-testid`, which `screen.queryByTestId` reads:

```tsx
  it('draws a ring on the reference still when a joint is flagged', () => {
    renderPhase(
      { severity: 'major', headline: 'h', observation: 'o', whyItMatters: 'w', correction: 'c', priorityJoint: 'hip' },
      { referenceLandmarks: Array.from({ length: 33 }, () => [0.5, 0.5] as [number, number]) },
    );
    expect(screen.queryByTestId('reference-ring')).not.toBeNull();
  });

  it('draws no ring when the phase has no flagged joint', () => {
    renderPhase(
      { severity: 'good', headline: 'h', observation: 'o', whyItMatters: null, correction: null, priorityJoint: null },
      { referenceLandmarks: Array.from({ length: 33 }, () => [0.5, 0.5] as [number, number]) },
    );
    expect(screen.queryByTestId('reference-ring')).toBeNull();
  });
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test --workspace app -- referenceRing`
Expected: FAIL — `Cannot find module './referenceRing'`.

- [ ] **Step 3: Fetch once per card**

In `AttemptComparisonCard`, alongside the existing `skillContent` handling:

```tsx
  const [referenceFrames, setReferenceFrames] = useState<ReferenceFrames | null>(null);
  useEffect(() => {
    let cancelled = false;
    // getReferenceFrames caches per skill and resolves null on failure, so
    // this never throws and never refetches across cards of the same skill.
    getReferenceFrames(attempt.skill).then((frames) => { if (!cancelled) setReferenceFrames(frames); });
    return () => { cancelled = true; };
  }, [attempt.skill]);
```

Pass `referenceLandmarks={referenceFrames?.frames[phase] ?? null}` and `side={referenceFrames?.side ?? null}` into each `PhaseBlock`.

- [ ] **Step 4: Write the geometry module**

Create `app/lib/referenceRing.ts`:

```ts
import { JOINT_TO_LANDMARKS, projectLandmark } from 'pipeline';

/** Diameter in points. Large enough to read against a busy frame, small
 * enough not to hide the joint it is marking. */
export const REFERENCE_RING_SIZE = 44;

/**
 * Where to place the ring marking the reference clip's own position for the
 * joint the coach flagged - or null when there is nothing to mark.
 *
 * Every decision lives here so the component is a circle and nothing else.
 *
 * Note the contrast with `buildOverlayPlan`, which THROWS on a joint it
 * cannot place: that function is the single source of truth for what an
 * overlay contains, so an unmappable joint there is a real bug and a
 * silently-missing callout is indistinguishable from a phase the coach chose
 * not to flag. Here the reference still is already correct without the ring,
 * and taking the whole card down over a decoration would be the worse
 * failure. Warned, never silent.
 */
export function referenceRingPosition(
  landmarks: Array<[number, number]> | null,
  joint: string | null,
  side: string | null,
  container: { width: number; height: number },
  aspect: number,
): { left: number; top: number } | null {
  if (!landmarks || !joint) return null;
  const pair = JOINT_TO_LANDMARKS[joint];
  if (!pair) {
    console.warn(`[referenceRing] no landmark mapping for priority joint "${joint}"`);
    return null;
  }
  const point = landmarks[side === 'left' ? pair[0] : pair[1]];
  if (!point) return null;
  const { x, y } = projectLandmark(point, container, aspect);
  return { left: x - REFERENCE_RING_SIZE / 2, top: y - REFERENCE_RING_SIZE / 2 };
}
```

`side === 'left' ? pair[0] : pair[1]` rather than `side === 'right' ? pair[1] : pair[0]`: identical for the two real values, and it defaults a null side to the right-hand landmark instead of the left. Both skills are right-handed-only for v1, so a missing side should fall to the side the clip almost certainly shows.

- [ ] **Step 5: Draw it**

In `PhaseBlock`, the reference `Still` measures itself and renders the circle:

```tsx
  const [container, setContainer] = useState({ width: 0, height: 0 });
  const ring = referenceRingPosition(referenceLandmarks, feedback?.priorityJoint ?? null, side, container, aspect);
```

```tsx
      <View style={[styles.still, size === 'featured' && styles.stillFeatured, { aspectRatio: aspect }]} onLayout={(e) => setContainer(e.nativeEvent.layout)}>
        <Image … />
        {ring && (
          <View
            testID="reference-ring"
            pointerEvents="none"
            style={[styles.referenceRing, ring]}
          />
        )}
      </View>
```

```ts
  referenceRing: {
    position: 'absolute',
    width: REFERENCE_RING_SIZE,
    height: REFERENCE_RING_SIZE,
    borderRadius: REFERENCE_RING_SIZE / 2,
    borderWidth: 3,
    // Accent, not the severity colour: this marks where the REFERENCE has
    // the joint, not how wrong the athlete's is. Yours versus the target,
    // in two colours that never mean the same thing.
    borderColor: colors.accent,
  },
```

`onLayout` fires once at 0x0 before layout settles, which `projectLandmark` already handles by returning the origin — the ring appears at the top-left for one frame and then settles. If that flash is visible in Step 7's browser check, gate on `container.width > 0` rather than changing `projectLandmark`, whose zero-size behaviour is deliberate and tested.

Note this ring lands as soon as `priorityJoint` does, which is the same payload as the text. It does not wait on the second render pass the way the athlete's own burned-in circle does.

- [ ] **Step 6: Run the tests**

Run: `npm test --workspace app`
Expected: PASS.

`comparison.test.tsx` mocks the whole api module with `vi.mock('../lib/api', () => ({ listSkills: vi.fn().mockResolvedValue([]) }))`. Step 3 adds a `getReferenceFrames` call to `AttemptComparisonCard`'s mount, so that mock must gain `getReferenceFrames: vi.fn().mockResolvedValue(null)` or the card's effect calls `undefined` and the suite fails with an unhelpful error inside an effect.

- [ ] **Step 7: Commit**

```bash
git add app/lib/referenceRing.ts app/lib/referenceRing.test.ts app/components/PhaseBlock.tsx app/components/AttemptComparisonCard.tsx app/components/PhaseBlock.test.tsx app/components/comparison.test.tsx
git commit -m "feat(app): mirror the flaw callout onto the reference still

Drawn in React over the shared pre-rendered still rather than rasterized
per attempt, so it costs no render pass and no upload."
```

---

### Task 12: Bigger frames

**Files:**
- Modify: `app/components/PhaseBlock.tsx` (the `stillsRow` and `still` styles)

**Interfaces:**
- Consumes: the `wide` prop `PhaseBlock` already receives from `AttemptComparisonCard` (`useWindowDimensions().width >= layout.wideBreakpoint`).
- Produces: nothing new.

**On testing this task.** There is no unit assertion here, deliberately. `react-native-web` compiles `StyleSheet` entries to CSS classes rather than inline styles, so asserting `flexDirection` through jsdom tests the compiler, not the layout — and it is exactly the kind of test that passes while the screen is wrong. The two things that actually matter (are the stills legible at 390px, is there a horizontal scrollbar) are only observable in a browser, so Step 3's browser check is this task's verification and its results go in `STATE.md` per the repo's "never claim something works without the command that proves it" rule. The geometry this task could get wrong is already covered: `projectLandmark` (Task 7) and `referenceRingPosition` (Task 11) are what keep the ring on the joint when the container's aspect changes, and both are unit-tested.

- [ ] **Step 1: Make the row stack, and raise the caps**

```ts
  // Side by side at 390pt gives each still under 180pt of width, which is
  // why they read small - a joint position is not legible at that size. The
  // mirrored rings (Task 11) are what carry the comparison once stacked, by
  // putting the eye on the same landmark in both images.
  stillsRow: { flexDirection: 'column', gap: spacing.sm },
  stillsRowWide: { flexDirection: 'row' },
  still: { flex: 1, borderRadius: radii.still, overflow: 'hidden', backgroundColor: colors.ink, maxHeight: 440 },
  stillFeatured: { maxHeight: 520 },
```

and `<View style={[styles.stillsRow, wide && styles.stillsRowWide]}>`.

- [ ] **Step 2: Run the tests**

Run: `npm test --workspace app`
Expected: PASS — unchanged. Nothing here should move a test; if one does, the move in Task 10 changed behaviour it should not have.

- [ ] **Step 3: Verify it in the real app**

Run: `npm run web --workspace app` (or `npx expo start --web` from `app/`)

Open a completed attempt's results. Check at a 390px viewport and at 1200px:
- stills are readable, joints distinguishable, no horizontal scroll at 390px
- the reference ring sits on the same joint as the burned-in circle on the athlete's still
- a clean phase shows no empty `WHY IT MATTERS` / `WHAT TO FEEL` headings
- the verdict chip colour agrees with the metric rows beneath it — a green chip must never sit above a red "Focus here"

Note in `STATE.md` what you observed, with the command. "Code complete, not yet tested" is not a status.

- [ ] **Step 4: Commit**

```bash
git add app/components/PhaseBlock.tsx app/components/PhaseBlock.test.tsx
git commit -m "feat(app): stack result stills on phone widths and raise the caps

Each still was under 180pt wide on a 390pt screen, which is too small to
read a joint position in."
```

---

### Task 13: Documentation and handoff

**Files:**
- Modify: `README.md`, `STATE.md`, `SESSION-NOTES.md`
- Modify: `.claude/skills/adding-a-movement/SKILL.md`
- Modify: `docs/PIPELINE.md`

- [ ] **Step 1: Update `adding-a-movement`**

Authoring `whyItMatters` is now part of adding a movement, and a skill file that omits it fails `validateSkill` at load time. Add it to the skill's metric checklist with one sentence on what makes a good line (mechanism, not instruction; true of the measurement rather than of an athlete) and a pointer to `docs/superpowers/specs/2026-09-10-per-phase-coaching-design.md` § 3.

- [ ] **Step 2: Update `docs/PIPELINE.md`**

§ 11's two-pass rendering now has a third mark: the reference-side ring, drawn in React from `GET /v1/skills/:id/reference-frames` rather than rasterized. Say explicitly that it is not a third render pass.

- [ ] **Step 3: Update `README.md`**

Per the repo's standing rule that the README reflects new features and architecture after every session: the results page now shows a per-phase verdict and a three-beat explanation, mechanism copy is authored per metric in `content/skills/*.json`, and there is a new `/v1/skills/:id/reference-frames` route.

- [ ] **Step 4: Rewrite `STATE.md` to match reality**

"Works today" entries need the command and its observed output. Include the per-workspace test counts as they now stand, and what Step 5 of Task 12 actually showed in the browser.

- [ ] **Step 5: Prepend a `SESSION-NOTES.md` entry**

This is the only handoff channel — there are no PR descriptions. Fill in "What this means for you" honestly. The two things the other session most needs to know: `coach_output` rows now carry a different shape and the app's legacy branch is what renders older ones, and every new skill file must author `whyItMatters` per metric or fail to load.

- [ ] **Step 6: Measure the coach call once and record it**

The spec's first consequence is that the call now returns more output tokens on flagged phases, and ADR 0012's measured baseline is 13-15s of a 23-25s total. Submit one real attempt per skill against a running backend and record the wall-clock time from submission to `status: complete`, alongside how many phases came back flagged. Put both numbers in `STATE.md` next to the existing ADR 0012 figures.

This is the only evidence that "terse for in-band phases" actually bought what it was chosen for. If the total has grown past roughly 35s, say so plainly in `SESSION-NOTES.md` rather than leaving it for the next session to discover — the two-call split the spec rejected is the fallback, and that decision should be revisited with a real number rather than re-argued from the same estimates.

- [ ] **Step 7: Run both gates**

Run: `npm test --workspace pipeline && npm run check-state --workspace scripts`
Expected: PASS both. These are the only gates that exist.

- [ ] **Step 8: Commit**

```bash
git add README.md STATE.md SESSION-NOTES.md docs/PIPELINE.md .claude/skills/adding-a-movement/SKILL.md
git commit -m "docs: per-phase coaching, authored whyItMatters, reference rings"
```
