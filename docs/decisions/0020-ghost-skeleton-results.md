# 0020. Results page leads with a ghost skeleton over your own clip

**Date:** 2026-09-19
**Status:** Accepted
**Deciders:** Travis

## Context

The results page (ADR-adjacent design work, not a numbered ADR: `docs/superpowers/specs/2026-09-10-per-phase-coaching-design.md`
and the 2026-09-17 next-rep redesign, see `STATE.md`) still asked an athlete
to read to learn something their eyes could see in a second. A completed
attempt rendered about 15 text blocks: a next-rep card, then four phases,
each with a headline and up to three labelled coaching beats (WHAT HAPPENED /
WHY IT MATTERS / WHAT TO FEEL, or KEEP DOING / WORK ON NEXT) plus metric
rows. Between reps - the moment that matters most, with the athlete standing
there about to swing again - the honest first question is "what do I change
on the next swing?", answerable in about five seconds with one visual and
one short line, not a paragraph.

Full detail and the approaches considered (text diet only; synced
side-by-side reference video; the ghost skeleton) are in
`docs/superpowers/specs/2026-09-19-results-feedback-redesign-design.md`.
This ADR records the decision that spec reached and, separately, what
shipped versus what the spec assumed.

## Decision

**The results page now leads with a replay of the athlete's own clip.** It
plays once at normal speed, slows approaching the coach's flagged phase, and
freezes there with the reference skeleton drawn as a ghost over the
athlete's own body - scaled and anchored to their torso, mirrored when the
reference is the opposite side. One cue of eight words or fewer
(`PhaseFeedback.cue`, enforced in code since `claude-sonnet-5` rejects a
non-default `temperature`) sits under the freeze. The full phase-by-phase
breakdown - beats, "Coach's take", "Since last session" - moves behind a
single "See full breakdown" tap.

**Second pass, 2026-09-20 (word count and numerals):** Travis read the
shipped page and asked for two more cuts - "less words... useful but
definitely less" on every prose field, and "no angle numbers, i dont think
users will find this information useful" on the metric rows. Full detail
and the caps table are in
`docs/superpowers/specs/2026-09-19-results-feedback-redesign-design.md`
§ "Second pass: fewer words"; the two lines below are what changed in what
the athlete actually reads and sees.

- **What the athlete reads is now word-capped everywhere, not just the
  cue.** Every prose field (`headline`, `observation`, `whyItMatters`,
  `correction`, `keepDoing`, `workOnNext`, `overallFeedback`,
  `drillRationale`, `progressNote`) has its own word cap
  (`coach/src/budgets.ts`, `FIELD_BUDGETS`), trimmed to its first sentence
  over budget and dropped to `null` if even that overruns - the same
  never-reject, always-degrade approach the original `cue` budget used, now
  applied to the whole output. A `PhaseBlock` also changed shape: a clean
  phase (`severity: 'good'`) now shows only its headline and cue, nothing
  else, not even a "Why?" toggle; a flawed phase shows headline and cue up
  front too, with the three beats and the metric rows still behind "Why?".
  Measured in a real browser at 390px: **28 words** on the first screen,
  **172** with the breakdown open, **227** with every "Why?" and drill
  "How" expanded.
- **No numerals anywhere on the athlete's page.** `MetricRow` no longer
  prints a numeric value or a "Reference lo-hi" line for any unit - the
  band track and the side-verdict words (plus the direction labels at the
  band's ends) now carry the *entire* comparison for every metric, where
  before only `deg` units hid their numbers and `s`/`ratio` still showed
  them. Prose is backstopped the same way: any field that cites a digit is
  trimmed to a number-free first sentence or dropped, and
  `fallbackCoaching`'s templates no longer splice a formatted measured
  value into a sentence - they name the side in words from the metric's own
  `directions` labels. **Devtools keeps its own independent numeric table**
  (`app/lib/metricInfo.ts`'s `roundForUnit`/`UNIT_SUFFIX` were deleted as
  dead code from the athlete-facing components, but devtools never
  depended on them) - this is an athlete-facing decision only, not a claim
  that the numbers are gone from the system. The only digits left anywhere
  on the athlete's page are the attempt timestamp and the phase strip's "3
  of 4 phases on reference".

The consequence worth flagging: a metric that is out of band but whose
direction label is generic (no authored `directions` copy for that side)
now leans entirely on the band track's visual position to communicate
"how far off" - there is no longer a number anywhere, even in the
breakdown, to fall back on if the track reads ambiguously at a glance.
Nothing measured this risk directly; it is a plausible cost of the
decision, not a proven one.

**Why the ghost over the athlete's own clip, not side-by-side reference
video:**

- **Egress.** A synced reference clip streamed per view is new egress on
  every result screen. The free Supabase plan's egress budget was already
  exceeded once (`docs/DEPLOYMENT.md` § Cost and growth). The ghost costs
  nothing beyond what the app already fetches: the key-frame landmarks for
  both athlete and reference, already paid for by the existing coaching
  call and reference ring.
- **History has no local video.** The athlete's clip lives on-device only
  (ADR 0014), and only for the just-recorded attempt - a history row has no
  attempt-to-file link. A side-by-side design that depends on the athlete's
  own video would work once per attempt and never again, which is exactly
  the class of problem the spec is trying to fix broadly, not for one
  screen.
- **Two camera angles and two bodies don't compare.** A broadcast reference
  clip and a phone clip differ in angle, distance and body size. Putting
  them side by side reproduces the "two small figures that don't compare"
  problem the framed-stills work (`app/lib/bodyFrame.ts`, `STATE.md`
  2026-09-17) already had to fix once. Drawing the reference skeleton
  directly onto the athlete's own frame is the most literal comparison
  possible: same body, same camera, one picture. The gap between the two
  skeletons is the feedback; no caption has to describe it.

## Consequences

**Good**

- Zero new egress. No reference video and no full reference landmark track
  ever leave storage for this feature - only the key-frame landmarks and
  stills already fetched.
- No new native module, no new EAS build. The ghost is drawn with React
  Native `View`s (one rotated bar per `pipeline`'s `POSE_CONNECTIONS` edge),
  not `react-native-svg`, so it also renders under `expo start --web`.
- First-screen text is measured, not guessed, at 19 words (cue 8 + trend 7 +
  button 4), confirmed by a DOM-walking word-count test in
  `app/components/results.test.tsx` rather than hand arithmetic. (This was
  the first pass's number; the second pass above cut the rest of the page's
  prose further and measured the whole card, including chrome the test
  region excludes, at 28 words.)

**Bad, and worth being honest about**

- **The hero falls back to a still flipbook whenever the local clip is
  gone** - a history attempt, a reinstall, or the video failing to load.
  The flipbook shows the same four framed key-frame stills with the ghost
  drawn on each and the same phase chips, but it is not a replay: there is
  no slow-into-focus, no freeze animation, just a still per phase. This is
  most attempts an athlete will ever look back at, not an edge case - only
  the just-recorded attempt has video.
- **A null ghost shows the athlete's frame with no ghost at all**, not the
  reference ring pair the spec's Error handling section describes
  (`ghostPose` returns `null` on missing landmarks or a degenerate torso;
  the still shows the athlete alone). The reference ring pair still exists,
  but only in the collapsed breakdown's `PhaseBlock`, not as a hero
  fallback. This was a controller ruling during implementation
  (`task-6-report.md`), not something the spec anticipated - flagged here
  so a future reader doesn't assume the spec and the code agree on this
  path.
- **The ghost is drawn with RN `View`s, not `react-native-svg`.** This
  avoids a new native module and EAS build, at the cost of a less precise
  rendering primitive (absolutely positioned, rotated rectangles standing
  in for stroked line segments) than a real vector renderer would give.
  Good enough for a skeleton overlay at phone resolution; would need
  revisiting if the ghost ever needs curves, fills, or anti-aliasing SVG
  gives for free.
- **The hip anchor makes a hip-flagged phase's focus markers collapse into
  each other, by design, not by accident.** `GhostSkeleton` draws two dots
  at the flagged joint - the athlete's own position and the reference
  target - joined by an arrow, so the gap between them IS the feedback. But
  `ghostPose` anchors the whole ghost at the athlete's own mid-hip
  (Decision, above), so when the flagged joint is the hip itself, both dots
  necessarily land within a couple of pixels of each other: there is no gap
  to show. A real browser check (390px, real landmark data) caught the
  visible symptom - two markers ~2px apart and a 3x3px arrow, reading as a
  broken render rather than a clean rep on that joint - and the fix is in
  `GhostSkeleton`, not `ghostPose`: markers closer than `MARKER_SIZE` (14px)
  apart draw only the athlete's dot, no arrow, no target dot. This is a
  standing limitation of anchoring at the flagged joint's own reference
  point, not a bug that can be fixed away without a different anchor
  strategy for hip flaws specifically.
- **Pixel alignment on a real device is unverified as of this writing.**
  `npm test --workspace pipeline` (441), `npm test --workspace coach` (120),
  and `npm test --workspace app` (327) all pass, and `npx tsc --noEmit -p
  app/tsconfig.json` is clean, but no one has held a phone up to this yet.
  `ghostPose`'s anchor-and-scale math is proven against a real-clip fixture
  in `pipeline/test/ghost.test.ts` (mid-hip anchor, torso length within 5%),
  not against a live camera frame. See `STATE.md` for what "verified" means
  here today.

## Alternatives considered

**A. Text diet only** - add the `cue` field, show only it, collapse
everything else, no ghost. Cheapest, and it is also the caption layer the
ghost needed anyway, so it shipped first as the foundation. On its own it
fixes wordiness but adds no visual explanation of what to change.

**B. Synced side-by-side video** - the athlete's clip (local) and the
reference clip (streamed) time-warped so phases line up, paused at the
focus phase. The most literally "video" option, and the one most people
would guess at first. Rejected for the egress, history-attempts and
camera/body-mismatch reasons above. Stays out of scope, listed in the spec
as a later option "if C proves out," with a cached per-skill reference clip
download as the mitigation for the egress cost if it is ever revisited.

**Reference ring pair as the null-ghost fallback (spec's original plan)** -
kept for the collapsed breakdown's `PhaseBlock`, but not used as the hero's
own fallback for a `null` ghost; the hero instead shows the athlete's frame
alone with a `console.warn`. Noted as a deviation above rather than a
considered-and-rejected alternative, since it was a mid-implementation
ruling, not a design-time decision.
