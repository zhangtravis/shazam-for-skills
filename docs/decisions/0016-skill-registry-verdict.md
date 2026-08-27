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
5. **PARTIALLY RESOLVED — the `coach`/`app` consumer layer was basketball-literal;
   the follow-up plan (`2026-08-27-skill-generic-coach-and-app`) fixed that layer
   only. The still-render path is a separate, still-open instance of the same
   bug.** `coach/src/contract.ts`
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

   **Not fixed by this: five hardcoded basketball phase arrays still exist on
   the live attempt/capture paths** - `workers/src/mocapWorker.ts`,
   `workers/src/coachWorker.ts`, `scripts/renderKeyFrameStills.ts`,
   `app/lib/onDeviceExtraction.ts`, and `devtools/review/server.ts` all still
   declare `const PHASES: Phase[] = ['setup', 'dip', 'release',
   'followThrough']`. `renderKeyFrameStills.ts` indexes `phases[phase]` for
   each of those four literal names; for a golf attempt (`address/top/impact/
   finish`) every lookup is `undefined`, so every still is skipped - the
   attempt still reaches `processing_status='complete'` with zero stills and
   no error. This is the same silent-omission failure mode item 5 otherwise
   fixed, just one layer downstream, and it is why a real golf attempt is not
   yet proven end-to-end - see STATE.md § Works today and § Blocked.

## Scope of this ADR

This records the **design-level** verdict — expressibility as JSON plus
shared-library additions — not an operational verdict that golf is live.
`golf-iron-swing` **is** ingested (5/5 clips, `video_clips`/`pose_extractions`
rows for each, a `reference_bands` row banded from 5 - meets the floor) and
`coach/` produces real, golf-specific coaching from it, proven at the
`coach/` layer by unit test. What remains unproven is a real golf attempt
through the live app end to end: the `app/` binary is still blocked (below)
and, independently of that block, item 5's still-render gap means an attempt
that did reach the server today would render zero stills. See `STATE.md` for
the current state and both blockers.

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
