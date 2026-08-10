# 0009. Per-skill laterality signal declarations are validated, not trusted

**Date:** 2026-08-01
**Status:** Accepted — Richard's session, GitHub issue #37
**Deciders:** Richard

## Context

[0003](0003-laterality-model.md) made `signal` (`peak_height` | `excursion` | `angular_velocity`)
a per-skill declaration in `content/skills.json`, rather than a hardcoded function, so laterality
detection generalizes past basketball. Nothing validates that a skill declared the *right*
signal. [Issue #9](0003-laterality-model.md#update-2026-08-01-github-issue-9) is proof this isn't
hypothetical: basketball declared `peak_height`, which is measurably wrong on 4 of 8
known-handedness clips (original + mirrored), and every one of the 121 tests in the suite passed
the whole time. A wrong declaration is currently indistinguishable from a right one - it doesn't
error, it just confidently measures the wrong arm.

This matters more as more skills ship (issue #22 blocks on it): `buildToleranceProfile` pools
every reference clip for a skill into one band, so one mis-sided reference clip corrupts the
only band that skill has - the exact failure mode [0003](0003-laterality-model.md) exists to
prevent, unresolved at the level that actually matters (the declaration itself, not just the
resolution code).

**The obvious fix - compute every signal and combine by confidence - does not work.** Measured
on `real-clip-free-throw-back`: `peak_height` → left, margin 3.3% (wrong); `excursion` → right,
margin 0.5% (right); `angular_velocity` → left, margin 54.0% (wrong, and not close - the guide
hand snaps off the ball fast enough to read a large elbow velocity that means nothing on a free
throw). Any margin-weighted vote picks the most confident signal, which here is the most wrong
one. `angular_velocity` isn't measuring laterality on this motion at all; it fails loudly with
high confidence rather than quietly, so combining signals amplifies the wrong answer instead of
diluting it. Per-skill declaration stays necessary, which is what makes per-skill *validation*
necessary.

## Decision

A skill's laterality declaration must cite evidence, and that evidence is checked by a test, not
trusted by convention.

1. **A reusable mirror helper** (`pipeline/src/mirror.ts`) - swaps every MediaPipe landmark into
   its anatomical opposite's slot, reflecting world-x (negation) and image-x (`1 - x`, since
   image coordinates are normalized to `[0, 1]`, unlike world coordinates). A right-handed
   clip's mirror is a left-handed clip by construction - ground truth with no manual labelling,
   real MediaPipe tracking noise and all. Honest limit: it's an exact symmetry, so it catches a
   signal that always returns the same answer, but adds no *independent* evidence beyond the
   original clip.
2. **A signal-scoring harness** (`pipeline/src/lateralityValidation.ts`'s `scoreSkillSignals`) -
   given a set of known-handedness clips (real + their mirrors, via `withMirrors`) and a skill's
   `limbSet`/`landmark`, scores every declared `LateralitySignal` and reports correctness +
   worst observed margin per signal. This is the tool that turns "which signal should this skill
   declare?" from a guess into a measurement - runnable directly via
   `npm run laterality-report --workspace scripts`.
3. **Declarations cite evidence.** `content/skills.json`'s `laterality` block gained
   `validatedAgainstFixtures` (which real fixtures backed this declaration) and
   `worstMarginRatio` (the tightest margin among them). `LateralityConfig` (the type
   `resolveLaterality` and every runtime consumer actually use) is UNCHANGED - these are
   evidence fields read only by the guard below, not new required fields for every caller.
4. **A guard that fails**
   (`pipeline/test/lateralityDeclarations.test.ts`, driven by
   `pipeline/test/fixtures/laterality-ground-truth.json`) - re-derives each skill's declared
   signal's correctness against its own ground truth and fails if: the signal is wrong on any
   clip (original or mirrored), the cited evidence doesn't match what's actually measured (a
   stale or fabricated `validatedAgainstFixtures`/`worstMarginRatio`), or the worst margin falls
   below `MIN_VALIDATION_MARGIN_RATIO` (0.1%) - deliberately much looser than the RUNTIME
   abstention bar (`CONFIDENCE_MARGIN_RATIO`, 1% as of this ADR - see `laterality.ts`'s own doc
   comment for the current value, since it's been recalibrated since), because those answer
   different questions: "is this signal ever the right choice for this skill" vs. "should this
   one live clip be trusted right now." Basketball's own `excursion` proves the distinction is
   real - it was correct on the back clip at a ~0.5% margin (above the 0.1% validation floor,
   below the runtime one), and abstaining live on that specific clip while still being the right
   declared signal are both correct at once.
5. **Ground truth is a data file, not new code per skill.** The guard globs
   `pipeline/test/fixtures/real-clip-*.json` (`import.meta.glob`, Vite/vitest-native) rather
   than statically importing each fixture by name, so a second skill's ground truth is a new
   entry in the manifest JSON plus its own real-clip fixtures - no new TypeScript in the harness
   or the guard.

## Consequences

**Good**

- A wrong per-skill signal declaration now fails the test suite with a specific, actionable
  message (which clips, which margin) instead of shipping silently - reproduced directly:
  reverting basketball's declaration to `peak_height` fails exactly the two new assertions this
  ADR adds, with the same 4/8 numbers issue #37 was filed with.
- `mirror.ts` and `lateralityValidation.ts` are genuinely reusable beyond this one guard - the
  report script is meant to be run by hand before declaring or changing any skill's signal.
- Unblocks issue #22 without the caveat it previously carried ("zero TypeScript changes" was
  mechanically satisfiable while silently wrong - it no longer is, for the laterality piece).

**Bad**

- `MIN_VALIDATION_MARGIN_RATIO` (0.1%) is as uncalibrated as `CONFIDENCE_MARGIN_RATIO` was at
  first - a starting point, not a value derived from a large clip set. A validated signal with a
  margin between 0.1% and the runtime floor (like basketball's `excursion` on the back clip) is
  real evidence the signal is right, but will still abstain at runtime on clips that thin - that's
  intentional, not a bug, but easy to misread as a contradiction without this ADR.
- Only `dominant_limb` (the only implemented model) is covered. `bilateral_symmetric` and
  `stance_handedness` remain unimplemented (separate problem, noted in issue #37) and this
  validation framework has no story for them yet.
- Adding a second skill still needs real, hand-verified reference clips before it can be
  validated at all - this closes the "declared the wrong thing and nobody checked" gap, not the
  "need real footage to check against" one.

## Alternatives considered

**Compute all signals, combine by confidence, drop per-skill declaration entirely.** Would
remove the authoring-risk surface this ADR exists to guard, at the cost of the config surface
[0003](0003-laterality-model.md) established. Rejected on measurement, not principle: on
`real-clip-free-throw-back`, a margin-weighted vote picks `angular_velocity`'s confident-but-
physically-meaningless answer over `excursion`'s correct, thinner one. A combination step has no
way to know a signal is measuring something irrelevant to this specific motion; only a
per-skill, evidence-checked declaration does.

**Trust the declaration, add rendering-based manual QA instead.** Cheaper to build - no mirror
helper, no manifest, no guard test - and consistent with `docs/PIPELINE.md` §12's existing
"render it and look" principle. Rejected as the primary mechanism because it doesn't scale with
issue #22's "3-5 skills" plan and depends on someone remembering to do it for every new skill;
kept as a complement (`devtools/review`), not a replacement - a passing guard proves the signal
is right on its cited evidence, a rendered still is still how you'd debug why it's wrong.

## Sequencing

Lands after [0003](0003-laterality-model.md) and after issue #9's `excursion` fix (both already
shipped) - this ADR guards the CLASS of bug #9 was one instance of, not a fix to any specific
declaration. Should land before issue #22 (authoring non-basketball skills) starts.
