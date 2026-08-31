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

Golf is now authored and its phase/metric logic is asserted against two real
down-the-line clips (`pipeline/test/golfSkill.test.ts`, `npm test --workspace
pipeline`, 235 passing). Ingestion into the reference band has not happened —
that is a separate, deliberately deferred step (see "Scope of this ADR"
below). This ADR records the design-level outcome and, more usefully, the
scope within which it is true.

## Decision

**The bet held.** `golf-iron-swing` is a JSON declaration
(`content/skills/golf-iron-swing.json`). No file in `pipeline/` branches on a
skill id.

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
   neither. Golf avoided this by using only centre-line landmarks. Separately:
   golf's own displacement metrics (`earlyExtension`, `headSway`) use raw
   image x with no facing resolution, so v1 restricts golf reference clips to
   right-handed golfers only (declared in the skill's `instructions[]`) - a
   left-handed or mirrored clip would invert their sign undetected.
5. **RESOLVED (2026-08-30) — the `coach`/`app` consumer layer AND the still-render
   path were both basketball-literal. The follow-up plan
   (`2026-08-27-skill-generic-coach-and-app`) fixed the consumer layer; the
   phase-array change of 2026-08-30 fixed the render/capture path.**
   `coach/src/contract.ts`
   used to hold a literal `PHASE_ORDER` (`['setup','dip','release',
   'followThrough']`) and a `METRIC_INFO` table of only basketball's six metric
   names; `app/components/MetricRow.tsx` read `METRIC_INFO[name]` directly.
   Golf's phases (`address/top/impact/finish`) matched nothing in
   `PHASE_ORDER`, so `groupDiffByPhase` silently produced an empty
   `perPhaseFeedback` for golf - no error, no coaching, nothing in the log.
   Both tables are now gone: `SkillConfig`/`SkillContent` carry `phaseOrder`
   and `metrics` off the skill's own declaration, `toCoachSkillConfig` is the
   one converter from registry to coach shape, and `groupDiffByPhase` /
   `metricInfoFor` now **throw** on a phase or metric the skill doesn't
   declare instead of silently omitting it. That throw is the reason widening
   `Phase`/`MetricName` from closed unions to `string` (in steps 1-5 of the
   original plan) is still safe: it converted what would have been a
   compile-time error into a runtime one, and this fix is what makes that
   runtime failure loud instead of silent. `coach/test/golfCoaching.test.ts`
   proves golf now produces non-empty, golf-specific `perPhaseFeedback`, and
   proves the guard fires (by throwing) when fed a mismatched hardcoded
   basketball phase order - see STATE.md § Works today for the verification
   command.

   **The second half, fixed 2026-08-30: EIGHT hardcoded basketball phase
   sites on the live attempt/capture paths** - `workers/src/mocapWorker.ts`,
   `workers/src/coachWorker.ts`, `scripts/renderKeyFrameStills.ts`,
   `app/lib/onDeviceExtraction.ts`, `devtools/review/server.ts`,
   `api/src/media.ts` and `api/src/routes/attempts.ts` each declared
   `const PHASES: Phase[] = ['setup', 'dip', 'release', 'followThrough']`,
   and `devtools/review/stages.ts` named the same four phases individually.
   Every golf `phases[phase]` lookup was `undefined`, so every still was
   skipped and the attempt still reached `processing_status='complete'` with
   zero stills and no error. All seven now derive the phase list from the
   resolved `phases` object (`Object.keys(extraction.key_frames)`, or the
   equivalent parameter) - deliberately NOT the skill's declared `phaseOrder`,
   because a phase detection failed to resolve has no frame to render.
   `renderKeyFrameStills` and `app`'s `extractPhaseStills` now throw when
   zero phases were resolved, so the silent-omission mode is closed at both
   ends.

   **Proven end to end on real golf video, 2026-08-30**, through
   `devtools/review`'s live-run on `rory-0s-7s.mp4`: phases resolved to
   `address=24 top=70 impact=102 finish=143`, `4/4 key-frame stills rendered`,
   and coaching came from Claude rather than the fallback. Basketball re-ran
   unchanged in the same session. Reaching that also required fixing
   `coach/src/schema.ts`: golf's empty `drillCatalog` produced `enum: []`,
   which the API rejects (`Invalid schema: Enum must be a non-empty array`),
   so every golf attempt had been degrading to deterministic coaching behind
   a single `console.error`. An empty catalog now omits the property entirely
   - `maxItems: 0` was also tried and is rejected under `strict`.

   What is still NOT covered: the live-run uses the deprecated Python
   extractor and calls the pipeline in-process, so `app/`'s own capture and
   the `api`->`workers` queue path remain unit-verified, blocked on the
   `app/` binary - see STATE.md § Blocked.

## Scope of this ADR

This records the **design-level** verdict — expressibility as JSON plus
shared-library additions — not an operational verdict that golf is live.
`golf-iron-swing` **is** ingested (5/5 clips, `video_clips`/`pose_extractions`
rows for each, a `reference_bands` row banded from 5 - meets the floor) and
`coach/` produces real, golf-specific coaching from it, proven at the
`coach/` layer by unit test. What remains unproven is a real golf attempt
through the live app end to end: the `app/` binary is still blocked (below).
Item 5's still-render gap is closed as of 2026-08-30, so that block is now the
only thing between here and an end-to-end golf attempt. See `STATE.md` for the
current state.

## Consequences

Adding a sport within that scope is a JSON file plus, realistically, one or two
more shared primitives. The vocabulary's shape records the sports that have
existed, not a survey of what sports need - which is deliberate (YAGNI), and
means it is expected to grow again rather than being finished.

Tennis (#22) is the next real test and will likely hit limits 1 and 4. Do not
pre-build for it; let it name what it needs.

Per-phase camera classification is an open follow-up under issue #40 — the
whole-clip `canonical_yaw_degrees` average is unreliable for rotating skills
like golf, so the mixed-view warning cannot be trusted for them (see Task 8).
No GitHub issue has been opened for this follow-up yet.
