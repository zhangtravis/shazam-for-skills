# Skill registry: declarative skills + phase-strategy library

**Date:** 2026-08-23
**Status:** Approved design, not yet implemented
**Issue:** [#11](https://github.com/zhangtravis/shazam-for-skills/issues/11). Unblocks [#22](https://github.com/zhangtravis/shazam-for-skills/issues/22) (tennis) but does not implement it.
**Supersedes nothing.** Extends ADR 0003 (laterality model) by implementing a second model.

## Problem

`content/skills.json` declares exactly one skill, and the pipeline hardcodes that skill's
assumptions in TypeScript:

- `pipeline/src/types.ts` — `ContractMetrics` is a closed interface of six basketball metrics,
  and `MetricName = keyof ContractMetrics` is threaded through 33 files.
- `pipeline/src/keyEvents.ts` — four hardcoded phases (`setup/dip/release/followThrough`), with
  `release` defined as the global extremum of wrist height.
- `pipeline/src/dtw.ts:19` — alignment signal hardcoded to `[elbowAngle, kneeAngle, elbowFlare]`.
- `coach/src/contract.ts` — `PHASE_ORDER` and `METRIC_INFO` as TypeScript literals.
- `app/lib/metricInfo.ts:10` — a third, hand-synced copy of the metric union.

Issue #11 calls making skills data "the riskiest bet in the plan": if a second sport needs
bespoke per-skill TypeScript, the abstraction is wrong, and we want to find that out. A golf
iron swing is a good probe precisely because it shares almost nothing with a free throw.

## Goals

1. A skill is **data**: adding a sport means adding JSON, not TypeScript.
2. Basketball's output is **byte-identical** before and after.
3. Golf `golf-iron-swing` is defined, its reference clips ingested, and its band built.
4. The verdict on #11's bet is legible — we can say which parts generalized and which did not.

## Non-goals

- Club, ball, or implement tracking. MediaPipe's body model never sees them (decided: body-only cues).
- Tennis (#22 remains open and is unaffected by this work).
- Re-enabling CI. It stays disabled per `CLAUDE.md` § CI/CD.
- Any change to how attempts are stored. No migration is required — see § Database.

## Approach

**Chosen: declarative metrics over a fixed measurement library.** Metrics become
`Record<string, MetricValue>`. A skill declares each metric by selecting and parameterizing a
named function from a library that lives in `pipeline/` and is shared across sports. This mirrors
what #11 already prescribes for phases ("a strategy library rather than per-skill code").
Compile-time exhaustiveness is replaced by one validated load boundary that fails loudly.

**Rejected — codegen the metric union.** A build step emitting a `MetricName` union across all
skills preserves compile-time types, but weakly: a basketball component could reference a golf
metric and still typecheck. It also needs a "generated output is current" check, and CI is
disabled in this repo, so nothing would enforce it.

**Rejected — a TypeScript module per skill.** Strongest typing, but it contradicts #11's premise
directly: every new sport becomes a code change.

Some code per skill is unavoidable — "shoulder turn in degrees from the shoulder and hip lines"
cannot be expressed in JSON without inventing a DSL, and a DSL is worse than a library. The
design draws the line at: **the declaration is data, the computation is a named, tested function.**

## Architecture

### Registry shape

`content/skills.json` becomes `content/skills/<id>.json`, one file per skill.

One file per skill rather than one array because work goes directly to `main` with no PR review
(ADR 0008), and `CLAUDE.md` records conflict markers reaching tracked files four times in the
previous repo. Two people editing two sports in one array conflict every time; in two files,
never.

`scripts/ingestReferencesIOS.ts:94` already reads array-or-object, so it needs the smallest change
of the three readers. `api/src/routes/skills.ts:26` and `workers/src/coachWorker.ts:45` both assume
a single object and must move to the shared loader.

### `skill-registry/` (new workspace)

Node-only. Owns file I/O and validation; exports `loadSkill(id)` and `listSkillIds()`.

It cannot live in `pipeline/` (which stays pure — no `fs`, no network) and cannot live in
`scripts/` (laptop-only tooling that never ships, whereas `api/` and `workers/` do ship).

Validation runs at load and fails loudly on: an unknown measurement function name, params that do
not match the function's declared arity, a metric whose `phase` is not among the skill's declared
phases, or a tolerance whose `ceiling` is below its `tolerance` (the invariant `pipeline/src/diff.ts:46`
already checks at runtime). This boundary is what replaces the compile-time union.

### Types (`pipeline/`, pure)

```ts
interface MetricDeclaration {
  name: string;
  label: string;
  unit: 'deg' | 's' | 'ratio';
  phase: string;
  measurement: { fn: string; params: Record<string, string | number> };
  tolerance: { tolerance: number; ceiling: number; min: number; max?: number };
}

interface PhaseDeclaration { name: string; strategy: { fn: string; params: Record<string, string | number> }; }

interface SkillDefinition {
  id: string; name: string; estimator: 'body';
  /** Which camera-plane classification this skill's references are shot in
   *  (`cameraAngle.ts`). Band build warns when contributing clips disagree. */
  referenceView: 'coronal' | 'sagittal';
  laterality: LateralityConfig;
  phases: PhaseDeclaration[];
  metrics: MetricDeclaration[];
  alignmentSignal: string[];      // replaces dtw.ts's hardcoded triple
  instructions: string[];
  drillCatalog: DrillSpec[];
}
```

`ContractMetrics` is replaced by `Metrics = Record<string, MetricValue>`.

### Measurement library (`pipeline/`, pure)

Named functions over world landmarks, following the existing signature style in
`pipeline/src/angles.ts` (`(world: WorldLandmark[], side: Side) => number`, with `side` omitted for
side-agnostic functions):

| Function | Meaning | Used by |
|---|---|---|
| `jointAngle(a, b, c)` | degrees at joint `b` | free throw (`elbowAngle`, `kneeBend`) |
| `segmentAngleFromVertical(a, b)` | tilt of a segment from vertical | free throw (`elbowFlare`), golf (`spineTilt`, `spineTiltAtImpact`) |
| `distanceRatio(a, b, c, d)` | \|ab\| / \|cd\| | free throw (`stanceWidthRatio`) |
| `landmarkDisplacement(landmark, from, to, axis, normalizeBy)` | displacement of a landmark between two phases along one body-relative axis | golf (`earlyExtension`, `headSway`) |
| `landmarkHeight(landmark, phase, normalizeBy)` | height at a phase, normalized | golf (`handHeightAtTop`) |
| `holdDuration(signal, threshold)` | seconds held | free throw (`followThroughHold`), golf (`finishHold`) |

**Axes are body-relative, never image-relative.** `axis: "toward_ball"` resolves from the golfer's
own facing direction at `address`, not from the image x axis. Without that, every displacement
metric flips sign for a left-handed golfer, and a mirrored clip could never be pooled with an
unmirrored one.

Adding a sport is JSON. Adding a *kind of* measurement is one tested library function every sport
can then use.

Two functions from an earlier draft — `segmentRotationDelta` and `segmentRotationSeparation`, for
shoulder turn, hip turn, and X-factor — are **not built**. Down-the-line footage cannot measure
rotation about the vertical axis reliably (see § Golf skill definition), so no skill declares them.
They are the obvious first addition whenever a face-on skill arrives.
### Phase strategy library (`pipeline/`, pure)

The four strategies #11 names, **extracted from today's `keyEvents.ts`, not reimplemented from
its description**:

| Strategy | Free throw | Golf iron |
|---|---|---|
| `onset_of_motion` | `setup` | `address` |
| `extremum_of_signal` | `dip` (wrist-height minimum) | `top` (maximum shoulder rotation) |
| `extremum_of_signal` | `release` (global wrist-height maximum) | `impact` (hand-height minimum after `top`) |
| `hold_after_extremum` | `followThrough` | `finish` |

`impact` is a body-only proxy: the true impact frame is defined by the clubhead, which the model
never sees. The hand-height minimum after `top` is the closest observable stand-in, and the skill
file must say so in a comment so no one later mistakes it for real impact detection.

### Laterality

`pipeline/src/laterality.ts:295` throws for every model except `dominant_limb`, with the reason in
the error: the others are declared in ADR 0003 but unimplemented because no skill used them, "so
there is nothing to validate an implementation against."

**Golf's metrics do not use a side at all.** Spine tilt, hip displacement, head sway, hand height,
and hold duration are side-agnostic once measured on a body-relative axis. `dominant_limb` would be
both wrong — a golf swing carries both wrists together on one arc, so the excursion signal cannot
separate them — and unnecessary.

Golf therefore declares **`bilateral_symmetric`**, already named in ADR 0003, meaning *this skill's
metrics require no side resolution*.

This forces one type-level decision. `LateralityResultBase` requires `side: Side`, so "no side
applies" is currently unrepresentable. Preferred fix: add a `basis: 'not_applicable'` variant to
`LateralityMargin` with `side` absent on that variant, matching the pattern issue #42 established —
encode a not-applicable case as the *absence* of a field, never a magic value. Consumers in
`mirror.ts` and `canonicalize.ts` narrow on `basis` before reading `side`, which the existing
discriminated union already forces them to do.

**v1 constraint: golf reference clips are right-handed golfers only.** Mirroring a left-handed
swing into the same band is sound in principle but needs its own validation, and no ground truth
for it exists yet.

An earlier draft of this spec proposed implementing `stance_handedness` with a new
`rotation_direction` signal. That is dropped: the signal reads the sign of shoulder rotation, which
is precisely what down-the-line footage cannot see.
### Coach

- `METRIC_INFO` and `PHASE_ORDER` are populated from the skill config. `coach/src/contract.ts:11-21`
  already documents this exact migration and notes its shape is what the config should provide, so
  callers of the export do not change — only where it is populated from.
- The Claude tool schema is **generated per skill** from the metric declarations, so the forced
  `tool_choice` enum lists that sport's metrics. Grounding comes from strict schemas and forced
  tool choice, not sampling params (`CLAUDE.md`), so the generated schema stays strict.

### API and app

`GET /v1/skills/:id/content` gains the metric declarations (name, label, unit, phase order).
`app/lib/metricInfo.ts`'s hardcoded union and table are deleted; the app renders whatever the API
sends.

This removes a real hazard rather than adding work: that file is a deliberate hand-synced duplicate
of `coach/src/contract.ts` (the app has no dependency on `pipeline`/`coach` by design, talking to
`api/` over HTTP). Hand-syncing one sport was tenable; hand-syncing every sport is not.

`GET /v1/skills` is unaffected — it lists skills that have `video_clips` rows via
`SupabaseStore.listSkills()`, so golf appears in the app's picker only once its clips are ingested.

### Database

**No migration.** No metric or phase name appears anywhere under `supabase/migrations/` — metrics
are stored as JSON blobs. `supabase-client/src/types.ts:81` types stored features as
`ContractMetrics` and relaxes to the dynamic map. This is the single largest piece of luck in the
change: the schema never encoded the basketball assumption.

## Golf skill definition

`content/skills/golf-iron-swing.json`, `estimator: "body"`, `referenceView: "sagittal"`, phases
`address/top/impact/finish`.

Id is `golf-iron-swing`, not `golf-swing`: a driver and a wedge share phases but not tolerances,
and they will want their own entries later.

**Filmed down-the-line** — camera behind the golfer, along the target line. Note this registers as
a *sagittal* ("side") view under `cameraAngle.ts:8-15`, because a golfer stands side-on to the
target, so the shoulder line runs away from the camera in depth. It is **not** the coronal "back
view" that basketball's `real-clip-free-throw-back.json` fixture represents. The two sports use
the word "back view" for opposite classifications.

The down-the-line image plane contains *toward/away from the ball* and *vertical*. Every metric
below lies in that plane. Rotation about the vertical axis does not, which is why no shoulder- or
hip-turn metric appears: at `address` the shoulder line is maximally foreshortened, so a turn
measured against that baseline would rest on MediaPipe's least accurate axis.

| Metric | Phase | Measurement | Coaching cue |
|---|---|---|---|
| `spineTilt` | `address` | `segmentAngleFromVertical(hipCenter, shoulderCenter)` | posture at setup |
| `spineTiltAtImpact` | `impact` | same function, evaluated at `impact` | posture kept, not lost |
| `earlyExtension` | `impact` | `landmarkDisplacement(hipCenter, address, impact, toward_ball, torsoLength)` | hips thrusting toward the ball — the classic down-the-line fault |
| `headSway` | `impact` | `landmarkDisplacement(nose, address, impact, toward_ball, torsoLength)` | head steady through the strike |
| `handHeightAtTop` | `top` | `landmarkHeight(wristCenter, top, torsoLength)` | swing length and arc |
| `finishHold` | `finish` | `holdDuration` | balanced, held finish |

`spineTilt` and `spineTiltAtImpact` are two declarations of the *same function at different
phases*, not a derived metric. The band comparison carries the "did posture change" judgement, so
no metric needs to reference another.

**Leg metrics are deliberately excluded.** From directly behind, the trail leg occludes the lead
leg along the depth axis, so any knee or ankle metric would rest on low-visibility landmarks.
## Compatibility and testing

1. **Golden-output gate.** Basketball's metrics through the registry must equal basketball's
   metrics through the hardcoded path, on the existing real-clip fixtures. This is the primary
   safety property of the whole change.
2. **`npm test --workspace pipeline` (143 tests, 19 files) passes unmodified.** In particular
   `keyEvents.test.ts` and `keyEventsSmoothingBoundary.test.ts` must not be edited — they are the
   evidence that strategy extraction preserved behaviour.
3. Unit tests per measurement function and per phase strategy.
4. Validation tests: unknown function name, bad arity, phase mismatch, and inverted tolerance
   each fail loudly with a pointed message.
5. A real-clip assertion for golf once clips are ingested. Per `CLAUDE.md`, a real-clip assertion
   beats a synthetic one; synthetic tests cannot catch what is only wrong on noisy data.

## Risks

| Risk | Why it matters | Mitigation |
|---|---|---|
| **Strategy extraction loses `keyEvents.ts`'s subtlety** | That file carries ~90 lines on smoothing-window boundaries and why a centered window at a sharp minimum picks the wrong frame. This is the highest-risk part of the change. | Extract, never reimplement. Existing tests stay untouched as the proof. |
| **Mixed camera views silently corrupt the band** | `rebuildBand` has no camera-angle filter, and view-sensitive metrics pooled across views widen the band with camera artifact rather than form variation. Tolerances quietly stop meaning anything. | `referenceView` declared per skill; band build warns when contributing clips straddle classifications, using the `canonical_yaw_degrees` already stored per extraction and read by nothing today. |
| Down-the-line occludes the lead side | A golfer's feet are parallel to the target line, so from behind, the trail leg occludes the lead leg, and the lead arm sits behind the torso for much of the swing | The metric set deliberately uses no limb-specific landmarks |
| Loss of compile-time exhaustiveness | A typo'd metric name becomes a runtime error | Validated load boundary; failures are loud and early |
| `bilateral_symmetric` needs a type change | `LateralityResultBase` requires `side: Side`, so "no side applies" is currently unrepresentable | Add a `not_applicable` basis variant, following issue #42's absence-not-sentinel pattern |
| Golf band unusable at low clip counts | `reference-bands/src/rebuildBand.ts:32-34`: at `nClips === 1` every band has `min === max === mean` and flags essentially any attempt as wrong; the floor is 5 | Gather >= 5 golf clips before building the band. `npm run harvest-youtube` is the source |
## Sequencing

1. `skill-registry/` workspace, types, and validation. Basketball still hardcoded.
2. Measurement library, extracted from `angles.ts`/`metrics.ts`. Golden-output gate goes green.
3. Phase strategy library, extracted from `keyEvents.ts`. Existing tests unmodified.
4. Registry file split; `api/`, `workers/`, `scripts/` move to the shared loader.
5. Coach and app become skill-driven; `app/lib/metricInfo.ts` deleted.
6. `referenceView` field, plus the mixed-view warning at band build.
7. `bilateral_symmetric` implemented, including the `not_applicable` laterality variant.
8. `golf-iron-swing.json` authored; clips ingested; band built (needs >= 5 clips).

Steps 1-5 are refactors with basketball as the regression oracle and can land independently of
having any golf footage. Steps 6-8 need the clips.
## Verdict criteria for #11

The bet **holds** if golf is expressible as JSON plus additions to the shared libraries.
The bet **fails** if golf requires branching on skill id anywhere inside `pipeline/`.
Either outcome is recorded in an ADR when this lands.
