# Per-phase coaching: structured feedback, grounded explanation, and frame highlights

**Date:** 2026-09-10
**Status:** Approved in conversation on 2026-09-10, not yet implemented

## Problem

The results card shows an athlete the difference between their measured angles and the
reference's, and almost nothing else. A phase block renders a title, two stills, and a list of
`MetricRow`s reading `0.19x` against `Reference 0.04x`, flagged red. That tells the athlete a
number is wrong. It does not tell them what happened, why it matters, or what to change.

Two things make this worse than it needs to be.

**The per-phase coaching already exists and is thrown away.** `CoachOutput.perPhaseFeedback`
(`coach/src/types.ts`) carries a one-to-three sentence coaching line per phase, written by the
Claude call, persisted to `attempt_evaluations.coach_output`, served by `api/`, and typed in
`app/lib/api.ts`. Its only consumer in `app/` is `app/lib/renderCallout.ts`, which reads
`priorityJoint` and ignores `feedback` entirely. `AttemptComparisonCard.tsx` renders
`overallFeedback`, `progressNote` and drills once per card, and nothing per phase but metric
rows.

**The frame highlight already exists and is unlabelled.** `buildOverlayPlan`
(`pipeline/src/overlay.ts`) resolves `priorityJoint` to a landmark, picks left or right from the
clip's own `side`, and draws a red circle, which `renderCallout.ts` burns into the phase still as
ADR 0018's second pass. Nothing on screen says what the circle means, nothing ties it to text
that is not rendered, the reference still has no matching mark to compare against, and the circle
is the same red whether the deviation is two degrees or twenty.

## Goals

1. Every phase explains itself: a scannable verdict, and for a flagged phase, what happened, why
   it matters, and what to feel.
2. Explanations of mechanism are grounded in authored content, not in model recall.
3. The verdict on screen can never contradict the numbers directly beneath it.
4. The highlighted region in the frame is labelled, coloured by severity, and mirrored on the
   reference still so the eye lands on the same landmark twice.
5. The stills are large enough to read a joint position on a phone.

## Non-goals

- Region or segment highlights (spine, lead arm, hip line) instead of single joints. Worth
  revisiting for golf's `spineTilt`, which is genuinely a segment, but it reaches the Swift
  rasterizer and is out of scope here.
- Re-analysing or backfilling historical attempts.
- Serving per-metric `whyItMatters` to the app for display on `MetricRow`. The phase-level
  explanation covers it; a second copy on screen is noise.
- A second Claude call to improve perceived latency. One call, with in-band phases answered
  tersely, keeps the added latency small enough not to justify doubling the cost and the failure
  modes.

## Design

### 1. `PhaseFeedback` gains four fields; `feedback` becomes legacy-read

```ts
export type Severity = 'good' | 'minor' | 'major';

export interface PhaseFeedback {
  severity: Severity;
  /** One short verdict line, e.g. "Hips thrusting toward the ball". */
  headline: string;
  /** One or two sentences on what the measurements show. Present on every
   * phase: a clean phase's is the reinforcing line section 5 renders. */
  observation: string;
  /** Mechanism and fix. Null on a clean phase - there is nothing to explain
   * and nothing to correct. */
  whyItMatters: string | null;
  correction: string | null;
  priorityJoint: Joint | null;
  /** LEGACY. Written by every coach_output row before this change, never
   * written again. The app renders it only when `observation` is absent. */
  feedback?: string;
}
```

`coach_output` is persisted JSON, so adding keys is a compatible read: rows written before this
change simply lack them. The app branches on `observation` being present and renders older rows
through a plain legacy block. There is no migration and no backfill; re-running the coach on old
attempts would spend money to improve a history list nobody scrolls.

The tool schema (`coach/src/schema.ts`) gains the same fields on each phase object, with
`whyItMatters` and `correction` as `anyOf [{type: 'string'}, {type: 'null'}]`, `observation` as a
plain required string, and `severity` as a three-value enum.
This keeps one flat object rather than an `anyOf` discriminated union: `strict: true` has already
rejected two schema constructs in this package at runtime (`enum: []` and `maxItems: 0`, both
recorded in `schema.ts`'s own comment and verified against the real API), and a schema the API
rejects degrades every attempt to threshold text. The flat form expresses the same shape without
that risk.

### 2. Severity is clamped against the numbers, never trusted from the model

Nothing in any schema shape prevents the model from marking a flagged phase clean. But the diff
already says which metrics are out of band, so the check belongs in `parseResult`, deterministic
and after the fact.

Given the phase's own diffs:

- Zero out-of-band metrics: force `severity` to `'good'` and force `whyItMatters` and
  `correction` to `null`, keeping `observation` as the reinforcing line.
- Any out-of-band metric: floor `severity` at `'minor'`.
- Worst `|deltaFromMean|` exceeds the full band width `hi - lo`: `'major'`. Note that
  `deltaFromMean` is measured from the mean, so the band's own edge sits `(hi - lo) / 2` from
  it; `'major'` therefore means roughly twice as far out as the edge of the band, not merely
  outside it.
- `referenceRange` where `lo === hi` (a single reference clip existed, so any deviation flags):
  cap at `'minor'`. This matches the grounding rule already in the system prompt, which tells the
  model to treat deltas gently in exactly that case.

The failure this prevents is concrete and user-visible: a green `good` chip sitting directly
above a `MetricRow` reading **Focus here** in red, in the same block.

A flagged phase that returns a null `whyItMatters` or `correction` gets a loud `console.warn`
naming the phase, not a throw.
Throwing would degrade an otherwise-good response to deterministic threshold text over one
missing paragraph, which is worse output for the athlete than a block that renders two beats
instead of three. This is a deliberate exception to the repo's usual fail-loudly rule, made
because the fallback here is not an error path but a materially worse product.

### 3. `whyItMatters` is authored per metric, in skill content

`whyItMatters` is the one field not derivable from measurements. It is a biomechanical causal
claim, and the system prompt's standing rule is that the model has no video and may not assert
what it cannot know from the numbers. Left ungrounded, the model writes plausible coaching
folklore that nobody can verify.

`content/skills/*.json` `metrics[]` gains a required `whyItMatters: string`, alongside the
existing `label` and `unit`. Eleven lines to author: six for `basketball-free-throw`
(`elbowAngle`, `stanceWidthRatio`, `kneeBend`, `elbowFlare`, `releaseElbowExtension`,
`followThroughHold`) and five for `golf-iron-swing` (`spineTilt`, `spineTiltAtImpact`,
`earlyExtension`, `headSway`, `handHeightAtTop`). Required rather than optional, so an
unauthored metric breaks the build instead of producing a phase that quietly drops its
explanation.

The field flows through in one place. `skill-registry/src/validate.ts` rejects a metric that
omits it. `toCoachSkillConfig` (`skill-registry/src/coachConfig.ts`) carries it into
`CoachSkillConfig.metrics`, and `coach`'s `MetricInfo` gains it as a required field.
`coachConfig.ts` exists precisely so that a new required field on `SkillConfig` produces one
compile error rather than silently vanishing behind the three `as SkillConfig` casts its own doc
comment describes; this change is the first to exercise that.

`buildUserPayload` adds `why_it_matters` to each metric object it already emits. The system
prompt gains one rule alongside the existing grounding block: the model may combine and rephrase
the supplied `why_it_matters` lines for the phase's flagged metrics, and may not assert a
mechanism absent from them.

`fallbackCoaching` quotes the worst metric's authored line verbatim into `whyItMatters`, so
no-model output still carries a real explanation rather than omitting the field. It derives
`severity` by the same rules as section 2 and writes a `headline` from the worst metric's label.

### 4. Frame highlight: caption, severity colour, mirrored reference ring

**Caption.** One line under the stills: `Circled: your right hip`. Derived from `priorityJoint`
and the clip's `side` by a pure function. No model involvement.

**Severity colour.** `buildOverlayPlan` takes an optional callout colour instead of hardcoding
`OVERLAY_STYLE.flag`. `major` keeps flag red; `minor` gets a new amber token in both
`OVERLAY_STYLE` and `app/theme.ts`. A clean phase has a null `priorityJoint` and therefore no
circle, unchanged.

**Mirrored reference ring, drawn in React rather than rasterized.** Reference stills are
pre-rendered PNGs shared by every attempt of a skill. Re-rasterizing one per attempt to add a
circle would mean a second render pass, a second upload, and per-attempt copies of a shared
asset. Instead, a new route serves the landmarks and the client draws the ring as a positioned
view over the existing image:

```
GET /v1/skills/:id/reference-frames
-> { side, frames: { [phase]: [x, y][] } }   // already normalized 0..1
```

Landmark coordinates are stored normalized to [0, 1] already (`pipeline/src/types.ts`: "Image-space
landmark: normalized [0,1] x, y"), which is why `buildOverlayPlan` copies them straight into an
`OverlayPlan` whose own contract is normalized. The route therefore projects and selects; it does
not convert, and the client never needs frame dimensions.

Fetching them is not free, and an earlier draft of this spec got that wrong.
`loadReferenceMedia` (`api/src/routes/attempts.ts`) calls `getLatestPoseExtractionSummary`, whose
projection `POSE_EXTRACTION_SUMMARY_COLUMNS` **excludes** `landmarks` precisely because a full row
is 2.73 MB. So the landmarks are not already in hand; the route must call
`getLatestPoseExtraction` (the full row) and keep only the key frames.

That cost is paid once, not per request. The primary reference clip for a skill is the same clip
for every attempt (`getPrimaryReferenceClip`), so the route memoises its ~2 KB result in process,
keyed by extraction id. A cold API process pays one 2.73 MB read per skill; every subsequent
request is served from memory. The response is additionally cached client-side per skill.

The projection from normalized coordinates into a letterboxed `contentFit="contain"` box is a
pure function, `projectLandmark(normalized, containerSize, imageAspect)`, unit-tested on its own
including aspect ratios that do not match the container.

The reference ring is drawn in `accent` blue rather than the severity colour: yours versus the
target. It also lands immediately rather than behind the roughly 25-second coach call, because it
needs only `priorityJoint`, which arrives with the same payload as the text.

Note that `POSE_EXTRACTION_SUMMARY_COLUMNS` excludes `landmarks` deliberately, because a full row
is 2.73 MB. The new route must project only the key frames, never select the whole column into
memory for the general case.

### 5. Phase block layout

```
IMPACT                              * NEEDS WORK
Hips thrusting toward the ball
+--------------+--------------+
|     You      |  Reference   |
+--------------+--------------+
Circled: your right hip
WHAT HAPPENED   ...
WHY IT MATTERS  ...
WHAT TO FEEL    ...
  Hip thrust toward ball   0.19x  (ref 0.04x)
  Spine tilt at impact      31deg (ref 34-42deg)
```

A clean phase collapses to verdict, headline, one reinforcing line, and its metric rows.

Progressive loading (ADR 0013) is unchanged. Stills and metric rows render as soon as extraction
lands; the verdict chip and the three beats fill in behind them when the coach call completes.
The existing `PendingRow` stand-in continues to hold that space.

`AttemptComparisonCard.tsx` is already around 250 lines covering card chrome, phase iteration,
stills, and aspect math, and this change roughly doubles what one phase block renders. Phase
rendering moves to `app/components/PhaseBlock.tsx` and the verdict chip to
`app/components/SeverityChip.tsx`. This is targeted improvement to code the change is already
touching, not unrelated refactoring.

### 6. Bigger frames

Current caps are `still.maxHeight: 310`, `stillFeatured: 340`, and `phaseBlockWide.width: '48%'`.
On a phone the You/Reference pair splits one card width, so each still is under 180pt wide on a
390pt screen. That is why they read small.

Below `layout.wideBreakpoint` (800), the pair stacks vertically at full card width instead of
splitting it, roughly doubling each still's linear size. Side by side is retained above the
breakpoint, where there is width to spend. Caps rise to 440 and 520.

Stacking gives up at-a-glance side-by-side comparison on phones. Two 180pt stills in which the
joint positions cannot be read are not a comparison either, and the mirrored rings from section 4
are what carry the comparison once stacked, since they put the eye on the same landmark in both
images.

Verified against `expo start --web` at 390px and at 1200px before this is called done.

## Testing

Following the repo rule that a real-clip assertion beats a synthetic one, the coach changes
extend `coach/test/golfCoaching.test.ts`'s existing real-diff case rather than adding a parallel
synthetic suite.

- `pipeline` - `buildOverlayPlan` honours the callout colour and still throws on an unmappable
  joint; `projectLandmark` projection math, including aspect ratios that do not match the
  container and the degenerate zero-size container.
- `coach` - severity clamping in each of the four cases in section 2, one named test per case,
  since this is where the contradiction bug lives; clean phases keep `observation` and null the
  other two; a flagged phase returning a null `whyItMatters` or `correction` warns and survives; `fallbackCoaching` quotes authored copy and derives
  severity by the same rules.
- `skill-registry` - `validate.ts` rejects a metric missing `whyItMatters`.
- `api` - the new route's shape, its normalization, and a 404 for an unknown skill.
- `app` - the legacy `feedback` branch renders for a pre-change row; clean and flagged block
  shapes; caption text derived from joint and side; stacked versus side-by-side layout at each
  side of the breakpoint.

Gates, per CLAUDE.md: `npm test --workspace pipeline` and
`npm run check-state --workspace scripts`.

## Consequences

- One Claude call per attempt still, with more output tokens on flagged phases only. Expected
  coach-call latency rises from the 13-15 seconds ADR 0012 measured; in-band phases returning
  terse answers is what keeps that rise small. Worth measuring once on real attempts and
  recording in `STATE.md`.
- `coach_output` rows written from now on carry a different shape from those written before. The
  legacy branch in the app is the only thing that makes old history render, and it must not be
  removed until those rows are gone.
- **`derivePriorFlaws` reads `perPhaseFeedback[phase].feedback` in three places** and must move to
  `headline`: `workers/src/evaluateJob.ts`, `scripts/analyzeAttempt.ts`, and
  `devtools/review/server.ts`, each a deliberate copy of the others per their own comments. Left
  alone, every one of them would collect `undefined` once `feedback` stops being written, and the
  next session's `progressNote` would be grounded in nothing at all - silently, since the field is
  cast through `as` at each site and nothing would throw. Each keeps `?? p.feedback` so a
  pre-change previous session still yields real flaws.
- Authoring `whyItMatters` becomes part of adding a movement. The
  `adding-a-movement` skill needs updating to say so.
