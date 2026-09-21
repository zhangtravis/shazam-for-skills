# Session notes

Newest first. One entry per work session. Written for each other, not for Claude.
Plain language. If you use a term, use the real name of the thing.

---

<!-- PREPEND NEW ENTRIES DIRECTLY BELOW THIS LINE -->

## 2026-09-20 — Travis (agent): second pass on the results feedback — far fewer words, no numerals — NOT merged, NOT deployed

Same branch and worktree as yesterday's entry below (`worktree-results-feedback-redesign`,
`.claude/worktrees/results-feedback-redesign`). This is a separate session's work on top of
2026-09-19's ghost-skeleton redesign, not part of it - Travis read the shipped page and asked for
two more cuts, in his own words: "actually i want the feedback / written part used with less
words. I want the words to be useful but definitely less words," and about the metric rows, "no
angle numbers, i dont think users will find this information useful." To make room under
SESSION-NOTES.md's 15-entry cap, the oldest entry (2026-09-15, Richard, "closed the remaining
Supabase bill leaks; coaching timeout fixed") rotated into `docs/session-notes-archive.md`.

### What changed

Three commits, coach half then app half: `c7be392`, `19fa67b`, `22ca0ec`.

Every prose field the coach writes (headline, observation, whyItMatters, correction, keepDoing,
workOnNext, overallFeedback, drillRationale, progressNote - cue already had this) now has its own
word cap enforced in code, not just asked for in the prompt (`coach/src/budgets.ts`,
`FIELD_BUDGETS`: headline 6, observation 14, whyItMatters 16, correction 14, keepDoing/workOnNext
12, overallFeedback 20, drillRationale/progressNote 12). Over budget trims to the first sentence,
then to null if even that's too long - never rejected, same reasoning the cue budget already used.
A companion rule strips any digit from prose the same way, because the app half of this session
removed every number from the metric rows, so a number surviving in a sentence would be the only
one left on the page with nothing to anchor it. `fallbackCoaching`'s templates no longer splice a
formatted measured value into a sentence; they name the side in words from the metric's own
authored `directions` labels instead.

On the app side, `MetricRow` no longer prints a numeric value or a "Reference lo-hi" line for any
unit - `deg` already hid both, `s` and `ratio` now match it. No unit shows a number anywhere on the
athlete's page any more; the band track and the side-verdict words carry the whole comparison.
`PhaseBlock` now has two shapes: a clean phase (severity `good`) renders only its headline and cue
and nothing else - no caption, no beats, no metric rows, no "Why?" toggle at all, because a phase
with nothing wrong has nothing behind it worth a tap. A flawed phase shows headline and cue up
front too (moved back out from behind "Why?", where the first fix round had put them), with the
three coaching beats and the metric rows staying behind the tap. `DrillCard` now shows the drill's
name and why by default, with the step-by-step `how` behind a per-card "How"/"Hide" toggle, same
pattern as "Why?".

### Measured, not estimated

The "about 400 words" figure that first motivated this whole redesign was always an ESTIMATE,
derived from the old per-field prompt guidance ("1-2 sentences" x up to 8 fields x 4 phases) - the
old page was never actually measured. This session's result was measured, in a real browser at
390px (Expo web against a local mock API serving real fixture landmarks): **28 words** on the
first screen (the app's own budget test asserts <= 20 for the first-screen region excluding phase
chips - the 28-word figure includes surrounding card chrome that test region excludes), **172
words** with the breakdown open, **227 words** with every phase's "Why?" and every drill's "How"
expanded. The only digits left anywhere on the athlete's page now are the attempt timestamp and
the phase strip's "3 of 4 phases on reference."

### Docs

`docs/superpowers/specs/2026-09-19-results-feedback-redesign-design.md` gained a "Second pass:
fewer words (2026-09-20)" section (appended, original design untouched) with the caps table, the
no-numbers rule, the clean-phase shape, the drill toggle, and the measured counts.
`docs/decisions/0020-ghost-skeleton-results.md` gained a matching update describing what the
athlete now reads and sees, plus the no-numerals consequence: the band track and direction words
now carry the entire comparison for every unit, and devtools keeps its own independent numeric
table, unaffected.

### What this means for you

- **Still not merged, still not deployed, still no real-device check** - same as yesterday's
  entry. Nothing about this session changed that.
- **The hosted `coach-worker` still writes no `cue` and no capped, number-free prose until this
  deploys.** Every row today, old or new, falls back in the app to the first sentence of
  `correction ?? workOnNext` - the page still reads sensibly against today's production data, it
  just doesn't get the coach's own short, number-free line yet. This was already true before this
  session (the `cue` field itself was never deployed); it's still true now that the rest of the
  fields are capped too.
- **Verified, run on this tree just now:** `npm test --workspace pipeline` -> **441 passing**,
  `npm test --workspace coach` -> **146 passing**, `npm test --workspace app` -> **332 passing**
  (43 files - up from the 327/42 the app commit's own message reported; nothing in the working
  tree differs from that commit, so take the 332 as the current count, not a contradiction to chase
  down), `npx tsc --noEmit -p app/tsconfig.json` -> clean, `npm run check-state --workspace scripts`
  -> ok.
- **Docs only, this pass** - no source or test changes came out of this particular session; the
  three commits above already carried their own tests (see each commit's message for its own
  verified counts at the time).

## 2026-09-19 — Travis (agent): the results page leads with a replay and a ghost skeleton — NOT merged, NOT deployed

Built task-by-task (8 tasks, `.superpowers/sdd/2026-09-19-results-feedback-redesign/`) on branch
`worktree-results-feedback-redesign`, in a separate git worktree at
`.claude/worktrees/results-feedback-redesign`. This entry is task 8 - the doc pass after tasks
1-7 implemented and were reviewed (one fix round each). **Nothing in this entry is on `main` or
deployed.**

### What changed

Even with the next-rep card from the 2026-09-17 redesign, a completed attempt still opened onto
four phase headlines and up to three labelled beats each - readable, but not something you take
in standing there about to swing again. The page now opens with `ReplayHero`: the athlete's own
clip, muted, plays once, slows and freezes near the coach's flagged phase, and the reference
skeleton fades in as a ghost drawn over the athlete's own body - scaled to their torso, anchored
at the mid-hip, mirrored on the opposite side (`pipeline/src/ghost.ts`'s `ghostPose`, pure
coordinate math, no rotation fitting, so a real lean difference stays visible instead of getting
warped away). One cue of eight words or fewer sits under the freeze (`PhaseFeedback.cue`, new on
the coach schema, budget enforced in code because `claude-sonnet-5` rejects a non-default
`temperature`). Phase chips jump to any phase's freeze frame. Everything else - the beats, metric
numbers, "Coach's take", "Since last session" - moved behind one "See full breakdown" tap.
First-screen text measures at 19 words (cue 8 + trend 7 + button 4), by a test that walks the
actual DOM node by node rather than trusting `textContent` (adjacent `Text` elements don't get a
synthetic space between them in react-native-web, which undercounts if you're not careful - task
7's report has the full story).

When the athlete's own clip isn't on the phone - which is most attempts you'll ever look back at,
since only the just-recorded one has local video (ADR 0014) - the hero falls back to a still
flipbook: the same four framed key-frame stills with the ghost drawn on each, same chips, no
motion. `docs/decisions/0020-ghost-skeleton-results.md` is the new ADR: why a ghost over your own
clip beat a synced side-by-side reference video (egress - the free Supabase plan's already been
exceeded once; history attempts have no video to sync; two camera angles and two body sizes don't
compare, the same problem the framed stills already fixed once). It also flags where the shipped
behavior differs from the design spec: a `null` ghost (missing landmarks, degenerate torso) shows
the athlete's frame with no ghost at all and a `console.warn`, not the reference-ring-pair
fallback the spec described - that ring pair only survives inside the collapsed breakdown now.

A browser check (Expo web at 390px + Playwright, real landmark data through a local mock API)
rendered the results page end to end and found two real bugs, both fixed in a follow-up round:
**D1** - the hero's phase-chip row was `nowrap` with overflow visible, so at 390px the fourth
chip's right edge landed at 426px with no page scroll; "Finish" was clipped and untappable. It
wraps now. **D2** - the ghost is anchored at mid-hip, so when the flagged joint IS the hip the two
focus markers landed about 2px apart and the connecting arrow rendered 3x3px, reading as a
rendering glitch rather than real feedback. Markers closer than `MARKER_SIZE` (14px) apart now
draw only the athlete's dot - no arrow, no target dot; `GhostSkeleton.test.tsx` pins the threshold
on both sides. This is a real consequence of the hip-anchor design, not a one-off bug, and ADR
0020 now says so.

### What this means for you

- **This branch is not on `main` and nothing has deployed.** The hosted `coach-worker` still
  writes no `cue` field on any row, old or new, until someone merges this and runs
  `npm run deploy-hosted --workspace scripts`. Until then `phaseCue()` in the app already falls
  back to the first sentence of `correction ?? workOnNext`, so the page still reads fine against
  today's production data - it just doesn't get the coach's own compressed line yet.
- **No native module was added** (the ghost draws with RN `View`s on purpose, not
  `react-native-svg`), so this needs no new EAS build once it ships - a JS reload is enough for
  the app half.
- **A real device check has not been run.** Tests are green everywhere I touched
  (`npm test --workspace pipeline` 441, `npm test --workspace coach` 120, `npm test --workspace app`
  327, `npx tsc --noEmit -p app/tsconfig.json` clean) and `npm run check-state --workspace scripts`
  passes, but `ghostPose`'s anchor/scale math has only been checked against a real-clip fixture in
  `pipeline/test/ghost.test.ts`, not a live camera frame. The spec's own bar - "the ghost's hips
  must sit on the athlete's hips" - is unverified. That, plus a left-hander check (mirrored ghost
  on the athlete's hitting side), are `task-8-brief.md`'s remaining open steps. Do those before
  merging or deploying; the browser-check bugs above (D1/D2) are closed.
- If you're picking this up cold: `.superpowers/sdd/2026-09-19-results-feedback-redesign/task-{1..10}-report.md`
  has what each task built (task 9 is the browser-check fix round above; task 10 is the final
  review's fix wave, including this doc update), its TDD evidence and its self-review findings;
  `implementer-contract.md` in the same folder has the constraints everything was built under (no
  new egress, no new native module, `pipeline/` stays pure).

## 2026-09-17 (late) — Travis (agent): the results page tells you what to do next, and stops pointing the wrong way

Built on branch `results-page-ux` in a separate worktree, then merged into `main` and
**deployed (`c54dc5f`, acceptance 17/17)**.

### How I looked at it

Extracted all 15 of Travis's phone forehands in `test_vids/forehand` with the iOS harness,
replayed each through `scripts/replayAttempt.ts` against a local `api` + `coach-worker`, and
screenshotted Expo web at 390px and 1280px with headless Playwright. 7 clips completed; 8 were
refused before scoring (4 "filmed from behind", 3 "incomplete motion", 1 "couldn't tell which
arm"). I did not dig into those - worth a look, since they are real phone footage.

### Three things that were wrong, not just unhelpful

1. **The two stills could not be compared.** The athlete filled about a fifth of a 4K portrait
   frame; Alcaraz was a landscape frame letterboxed into a portrait box. Now each still is
   cropped around its athlete at ONE shared scale (`app/lib/bodyFrame.ts`), side by side at 3:4,
   so the bodies are the same height. The athlete's key-frame landmarks come from a new route,
   `GET /v1/attempts/:id/frames` (same shape and same key-frame-only read as
   `reference-frames`).
2. **Coaching pointed the wrong way.** An elbow at 152° against [101, 151] - a straighter arm
   than the range - was coached "that elbow needs to get to full extension... finish
   straightening". Cause: `elbowAngleAtContact.whyItMatters` only describes the bent side, and the
   coach was handed it whichever side you missed on. Metrics can now declare `directions`
   (`above`/`below`: a body-terms label plus that side's mechanism). The coach gets
   `side_of_range`, `side_meaning`, only that side's copy, and each phase's `severity`. Same
   attempt, re-coached with real Claude: "straightening out a touch too much... feel a soft
   elbow", with the matching drill.
3. **Drills were picked by prose.** The payload never included a drill's `fixes`, so a too-high
   finish got the wall extension (bent-elbow) drill. Drills can declare `side`, the model sees
   `fixes`, and `coach` removes any pick that doesn't target a metric missed on the side it
   corrects - Claude path and fallback both. I authored three forehand drills to fill the gaps
   (two follow-through, one soft-elbow).

### What changed on screen

Top of every result: `PhaseStrip` ("3 of 4 phases on reference"), then `NextRepCard` - the one
fix, the coach's correction, the drill, "closer than your last rep", and **Record your next
rep**. Metric rows name the side ("Straighter arm") and draw the band with your dot, instead of
"Focus here". Sessions has `ProgressPanel`: each metric's last 10 reps as dots, in-range count,
"Back in range / Slipped out", and a day streak. Dates read "Today at 11:26 PM".

### What this means for you

- **The hosted `coach-worker` runs the new prompt now.** Attempts coached before `c54dc5f` keep
  their old wording; only new reps get side-correct coaching and filtered drills. The app UI is
  JavaScript, so a JS reload picks it up - no EAS build needed.
- **Old app builds are safe.** `directions` is stripped from the served `definition`, because
  `findUnsupportedSkillFeatures` refuses metric keys an older pipeline doesn't know. There's a test
  pinning that (`api/test/skills.test.ts`).
- **Adding a metric:** if its `whyItMatters` only describes one side, add `directions`. Every tennis
  metric has both sides now, and a registry test requires it for tennis.
  `.claude/skills/adding-a-movement` doesn't mention `directions` or drill `side` yet. It has
  uncommitted edits on `main`, so I left it alone.
- Nothing here is a schema change or a migration. Not seen on a real phone.


## 2026-09-17 (late) — Travis (agent): "Detect my sport" could only ever ask

**Symptom.** With the picker on "Detect my sport", a real clip never came back as a sport. The
app always showed "Which one was that? We couldn't tell from the clip." with every skill listed.

**Cause.** Not the model and not the quota fix from earlier today. The request never reached the
route. `POST /v1/clip-classification` capped each frame at 200,000 base64 characters and lived
under Fastify's 1 MiB default body, sized on the assumption of ~50 KB frames. The phone sends
what `PoseExtractor.extractStills` writes: the clip's own 720p frame as JPEG at quality 0.9. I
encoded real 720p frames with the same encoder iOS uses (ImageIO, via `sips -s formatOptions 90`)
and got 140-241 KB each, up to 321,234 base64 characters. Four of those against the **deployed**
route:

```
classify 413 {"code":"FST_ERR_CTP_BODY_TOO_LARGE","message":"Request body is too large"}
```

The app treats a 4xx as final, `decideSkill` catches it, and it falls back to asking. So every
real clip asked. The 60/60 and 33/33 measurements passed because their frames were made by a
script at a small size. The same four frames at 480px came back `golf-iron-swing`.

**Fix (`api/src/routes/classify.ts`).** The route sets its own `bodyLimit`, the way
submit-extraction already does. The per-frame cap is now 1,000,000 characters, about 750 KB of
JPEG and 3x the largest frame I measured. The hosted edge handler already accepts 16 MiB, so
Fastify was the only gate. Nothing changes on the phone.

**Verified.**
- `api/test/classify.test.ts`: new "four frames the size a phone really sends" case. It failed on
  the old limit with `expected 413 to be 200`.
- Local `api` with iOS-encoded 720p frames: golf → `golf-iron-swing`, free throw →
  `basketball-free-throw`, tennis → asks forehand/backhand (by design).
- `api` 72, `pipeline` 459, `app` 224 (after rebasing onto Richard's still-size work).

**What this means for you.**
- **Deployed** (`e2bbbc2`, `deploy-hosted --apply`, acceptance 17/17). It is server-only, so no
  EAS build and no JS reload. Against production, the same iOS-encoded frames that got the 413
  now return golf, free throw, and the tennis family. Not yet tried from a phone.
- To repeat the check: take four 1280x720 frames from any clip, encode them with
  `sips -s format jpeg -s formatOptions 90`, and POST them. It returns 200.
- Possible follow-up: downscale the classification frames on the phone (~512px). That would
  cut upload and Claude tokens by about 4x. It needs a Swift change and an EAS build, and nothing
  here depends on it.

## 2026-09-17 — Richard (agent): stills render at one capped size; a cold-cache landmark read no longer times out

**What changed:**

- **Both rasterizers render a still at `OVERLAY_STYLE.maxRenderEdge` (1280 longest edge).** The
  overlay plan's stroke widths are ABSOLUTE pixels, so the same plan drew 3px lines over a 720p
  reference frame and over a 1080p+ phone frame - the same geometry at different relative
  thickness. One size makes those widths mean one thing, and stills are the largest thing an
  attempt writes to Storage: a 1920x1080 reference still went **208 KB → 114 KB** (measured, and I
  looked at it: skeleton and callout land correctly), and a phone's 1080x1920 still now renders at
  720x1280. `StillRenderSize.swift` holds the Swift half - CoreGraphics only, so `swiftc` tests it
  without a simulator, and `app/lib/stillRenderSizeSwift.test.ts` fails if its constant diverges
  from pipeline's, if the podspec stops compiling it, or if the renderer stops calling it.
  Reference stills re-rendered (`verify-reference-stills` OK 4/4). **The phone half of this and of
  the JPEG 0.8 change needs an EAS build.**
- **`withLandmarks` fetched every uncached row in one query**, which is fine warm and fatal cold:
  a fresh deploy worktree has no landmark cache, so it asked for 14 tennis references at once and
  got "canceling statement due to statement timeout" - Postgres detoasts and serializes all of
  them before sending any. Now three rows per query (~3 MB). **The deploy's own reference-phase
  gate caught this before production**; every local run had a warm cache and passed.

**What this means for you:** Nothing to do for the server - `deploy-hosted --apply` shipped
`ce9ef3c` with every gate passing unexempted (0/39 drift, stills 4/4, acceptance **17/17**, all
usage budgets OK). The two native still changes (size cap, JPEG 0.8) only reach a phone through a
new EAS build; until then the phone keeps writing full-resolution stills at 0.9. If you add a
rasterizer or change `OVERLAY_STYLE.maxRenderEdge`, change `StillRenderSize.swift` in the same
commit - the test pins them together.

**Verified:** pipeline 435, app 224, api 70, supabase-client 55, scripts 170 (12 skipped), plus the
Swift tests under `swiftc`; `tsc` clean in pipeline/app/scripts/supabase-client; `check-state` ok.
Live: usage report all OK (database 45.8 MB, storage 125.6 MB, 0 unreachable, 0 stale stills,
landmark decimals 4).

## 2026-09-17 — Travis (agent): tennis measures every phase but one; the app hang was a quota constraint

Three separate things, in the order they happened.

### 1. The app hung at "Analyzing your form… 100%"

Symptom from a real device: pick a clip, the bar fills, nothing after. No clip row was
created server-side at all, which put the failure before `createAttempt` - and the only network
call before that is skill detection.

`POST /v1/clip-classification` was returning **503 on every call** in production. The body was
`"Service temporarily unavailable"` (`edgeHandler.ts`'s catch-all) rather than the route's own
`"classification unavailable"`, which places the throw in `authorize`, before the route runs.
Called against the deployed function with a fresh anonymous session:

```
attempt:  ok=true
submit:   ok=true
classify: THREW new row for relation "api_quota_windows"
          violates check constraint "api_quota_windows_action_check"
```

Migration `20260916120000_classify_quota.sql` taught `consume_api_quota` a `classify` ceiling of
40/hour and left the TABLE's check constraint at `('attempt','submit')` from
`20260910164840`. The function computed the ceiling, reached its INSERT, and Postgres rejected
the row. The migration run was fine; the migration was incomplete.

Fix: `20260917120000_classify_quota_action_check.sql` - **written, not applied**, SQL only, no
redeploy needed after. Plus `scripts/test/quotaActions.test.ts`, which parses the migrations and
fails when the constraint and the function's case expression name different actions. Verified it
fails on the old state: `expected [ 'attempt', 'submit' ] to deeply equal [ 'attempt',
'classify', 'submit' ]`.

Worth keeping: a quota action lives in two places, and adding it to one fails closed at the
point of INSERT rather than at the point of definition.

### 2. `backswingTop` and `finish` are measured now

Both tennis skills declared metrics only at `ready` and `contact`, so the other two phases in
`phaseOrder` got a still and "Not measured for this skill yet". Three new metrics, every one
built on a frame signal the skill already computed for phase detection - no new pipeline
measurement code:

| skill | phase | metric | live band |
|---|---|---|---|
| forehand | backswingTop | `elbowAngleAtTop` | [129.46, 180.00] |
| forehand | finish | `followThroughHeight` | [1.07, 1.47] |
| backhand | finish | `elbowAngleAtFinish` | [146.50, 178.50] |

I measured every candidate signal at both phases across the committed real-clip fixtures before
authoring anything. That killed the obvious idea: **takeback height does not discriminate** (SD
0.39 on a mean of 0.60, one clip reading -0.07 - hand below the hips at the top), and neither
does backhand finish height (SD 0.39). Forehand finish height is the best metric in the skill at
SD 0.09.

My first tolerances were still too tight, and `tennisBandCoverage.test.ts` caught it - the band
flagged Nadal's follow-through and two others. Widened from the actual misses rather than from
the raw SD.

### 3. The tooling gap this exposed - read this if you ever add a metric

`reanalyze-references` compared stored **phases** only. Declaring a new metric moves no phase, so
all 39 rows reported "unchanged" and it wrote nothing - while `rebuild-band` takes each clip's
metrics from exactly that stored `features` column. The band would have come back silently
without the new metrics, and the phases would have stayed unmeasured with no error anywhere.

It compares metrics too now (added / removed / moved), reported separately from phase drift since
they mean different things. The two comparisons moved into `scripts/referenceDrift.ts` so they
are unit-testable without the script's database call - 9 tests, including the last-bit-float case
that would otherwise rewrite every row on every run.

### The backhand's backswingTop is deliberately left unmeasured

Three reference clips read 148-157° at the top; a fourth reads **109°**. Covering all four needs
a ±45° band, which after the 180° anatomical clamp spans nearly every elbow a human can produce -
a metric that can never flag a fault, and with the KEEP DOING work below it would actively praise
a takeback off a band that cannot discriminate.

I rendered the frames rather than arguing from the SD. The 109° clip is Dominic Thiem at a
genuine top - racket up behind the head, arm folded, ball still incoming, skeleton on his limbs.
So the frame is right and the number is real. What I still cannot tell is whether that is style
variation between one-handers or depth noise on an arm crossing the torso, because tracing the
comparison clip's elbow across frames 34-70 gives 148-164° the whole way, including a frame where
the arm looks clearly folded to the eye. More one-handed clips filmed where the takeback is not
occluded would settle it (#46). Incidentally, the Thiem clip has a coach standing in frame and
the extraction tracked the right person - a free data point for the multi-pose work.

**Verified.** `npm test --workspace pipeline` → **459**. `scripts` → 176 (9 new `referenceDrift`,
2 new `quotaActions`; live `rlsIsolation` still excluded, it needs the login role).
`check-state` → ok. Applied to production: 20/39 reference rows re-analysed (0 phase moves,
backup in `output/reanalyze-backup-2026-09-17T16-51-06-852Z.json`), both bands rebuilt (11 and 8
clips), `verify-reference-phases --fail-on-drift` → **0/39**, `verify-reference-stills` → OK 4/4.

### All of it is deployed now, and one more silent-skip bug on the way there

`hostingMigrations.ts --apply` ran and reported success while applying **six** migrations, not
seven: `HOSTING_MIGRATIONS` is a hardcoded allowlist rather than a scan of
`supabase/migrations`, and `applyMigration` throws on anything absent from it, so the new
constraint migration was skipped in silence and production kept 503ing after a run that looked
clean. Same failure family as the `features` column above, twice in one session: a list that has
to be kept in sync by hand, with nothing checking it. `scripts/test/hostingMigrations.test.ts`
now fails when the allowlist and the timestamped migrations on disk disagree.

After applying: `consume_api_quota` returns true for `classify`, and
`POST /v1/clip-classification` reaches its own validation (400 on an empty `images` array)
instead of the edge handler's 503.

Then `npm run deploy-hosted --workspace scripts -- --apply` shipped **`0a97371`** - acceptance
**17/17**, usage budgets all OK (database 45.5 MB of 350, storage 126.8 MB of 716.8).

Proven end to end on the hosted stack with `replayAttempt.ts` on `forehand-a8749840ad`: all four
phases measured (`elbowAngleAtTop` 162.35, `stanceWidthAtReady` 1.22, `elbowAngleAtContact`
112.11, `followThroughHeight` 1.44 - all in band) and real Claude coaching came back as

- `ready` KEEP DOING - "that stance width is locked in... keep setting up this wide before every ball"
- `backswingTop` KEEP DOING - "that elbow fold is locked in"
- `contact` WORK ON NEXT - "comfortable but not locked - as you push pace or get rushed, this is the metric that'll drift first"
- `finish` WORK ON NEXT - "finish high like you're reaching for something above your opposite shoulder"

with no number on any clean phase. Note the replayed clip is itself a reference clip (#39's
caveat: it contributes to the band it was graded against), so that run proves the plumbing and
the copy, not the band's calibration.

**What this means for you:** nothing is pending on the server - skill detection works, both
tennis bands and both deployed skill definitions agree, and a real attempt gets all four phases.
The phone's native half still needs `eas build` for the Swift extractor changes (PTS timestamps,
JPEG stills); phase detection and coaching are JavaScript and arrive on a reload. Neither of
today's features has been seen on a device or in a browser.

---

## 2026-09-17 — Travis (agent): a clean phase now says what to keep and what moves next

**The report:** "the current app works fine, I think I just want better feedback for when the
user's attempt is within range compared to the coaches... the primary takeaway of feedback is
supposed to be something that users will find useful in even better improving form + continue
working on or even continue doing."

**What was wrong:** "in band" was binary everywhere. `MetricRow` renders "In range" versus
"Focus here" and hides the number entirely for degree metrics, so a rep sitting on the very edge
of the reference range and a rep on the reference mean looked identical on the card. The coach
prompt made it worse on purpose: a phase with severity `good` was told to set `whyItMatters` and
`correction` to null, so a clean phase was structurally guaranteed to carry less than a flawed
one. Do everything right and the app had almost nothing to tell you.

**What changed.** Every phase whose metrics are all in band now also carries two new fields,
`keepDoing` and `workOnNext`, rendered as KEEP DOING and WORK ON NEXT beats under the existing
three. They apply per phase, so a rep with a real flaw in one phase still gets them on its clean
phases — Travis chose that scope deliberately over "only on a fully clean rep".

The part worth knowing: **which metric each line is about is computed, not asked.**
`coach/src/bandFit.ts` grades an in-band metric by |delta from mean| as a share of the distance
from the mean to the band edge *the athlete is on*. That asymmetry matters — `aggregateToleranceBand`
clamps a band to the metric's physical min/max, so dividing by half the total width would call the
same delta tight on one side and loose on the other. It buckets to `locked` / `comfortable` /
`edge`, and `planCleanPhase` assigns the pair: tightest metric to KEEP DOING, the one riding the
edge to WORK ON NEXT. A single-metric phase still fills one of the two, chosen by its own fit —
tennis `contact` is exactly that shape. Everything locked in means no WORK ON NEXT, because
singling out the marginally looser of two tight metrics invents a weakness. The deterministic
fallback consumes the same plan, so an outage changes the wording, never the subject.

**The bit I got wrong first, since it will come up again.** I told the model in the prompt not to
state numbers on a clean phase. It ignored it and wrote "Elbow extension at contact is 112 degrees
against a reference mean of 132" on a phase where nothing was out of band — which reads to an
athlete as a fault they do not have. The fix was not a firmer instruction. A clean phase is now
sent to the model **without any measurements at all**: no `user_value`, no `reference_mean`, no
range, no delta, just the label, the authored `whyItMatters`, and the computed `band_fit`. The
coach's existing grounding rule ("every number you state must appear verbatim in measured_diffs")
then makes the number impossible rather than discouraged. Same lesson as severity: if the payload
can settle it, do not ask the model to behave.

**Verified.**

- `npm test --workspace pipeline` → 459. `coach` → 98 (14 new `bandFit` tests covering the
  asymmetric band, the zero-width band, and each threshold boundary; 6 new fallback tests; 3 new
  `generateFeedback` tests pinning that a flawed phase cannot keep a praise line). `app` → 220
  (3 new `PhaseBlock` tests, including a pre-existing row with the fields absent).
  `npm run check-state --workspace scripts` → ok.
- **Real Claude, real clips, two sports** — leave-one-out over the committed tennis fixtures
  (band from every clip but one, held-out clip scored against it, same as
  `tennisBandCoverage.test.ts`) and the same for golf with `real-clip-golf-organic-9732` held out.
  Tennis came back fully clean: `ready` got a KEEP DOING about the stance, and `contact` — one
  metric, in band, riding the edge — got "That elbow extension is riding the loose end of the
  range - keep feeling the arm lengthen all the way through contact so it doesn't creep tighter as
  you swing harder." No number anywhere on either phase. Golf came back mixed: `address` and `top`
  got KEEP DOING, `impact` kept the three flaw beats with its numbers intact and no praise line.
  The golf run also timed out once on the way there, which proved the fallback path produces the
  same shape on the same clip.

**What this means for you:** nothing breaks. Both fields are optional on `PhaseFeedback`, so every
`coach_output` row written before today renders exactly as it did — `Beat` skips a null and an
undefined alike. If you add a skill, you author nothing new: the lines are assembled from the
`label` and `whyItMatters` your metrics already declare. **Not deployed** — this is JS/prompt only,
so it needs `npm run deploy-hosted --workspace scripts -- --apply` along with the tennis work
already queued in STATE.md's "Blocked", and the app half needs a JS reload, not an EAS build.
Also unverified on a phone or in a browser: the two new beats are covered by component tests only.

---

## 2026-09-17 — Travis (agent): the forehand contact frame was not the ball

**The report:** "the contact phase of the tennis forehand is slightly off, it doesn't happen when
the player racket hits the ball."

**What was wrong:** `contact` was the first frame where the racket wrist rose through a *fixed*
height — 0.4 torso lengths above the hip centre, declared as `contactAt` in
`content/skills/tennis-forehand.json`. Pose cannot see the ball, so a posture is the only thing
available, but that particular height is not the same posture on every player. Reading the ball
off the video on all eight forehand clips that have a hand-read impact frame (four already in the
tests, four I read this session off `scripts/downloads/`), the wrist sits anywhere from **0.36 to
0.84** torso lengths above the hips at the moment the ball is on the strings. Where a player's
wrist climbs through 0.4 slowly or noisily, the crossing fires well before the racket gets there:

- `nadal` swings on a flat path — the wrist stays between 0.36 and 0.47 for the twelve frames
  *before* the ball (173–184) — so the crossing landed at 178, **six frames early**.
- `forehand-90f633f4a3`: contact at 156, ball on the strings at 162, **six frames early**.
- `forehand-930a917375`: the wrist bumps to 0.61 at frame 204 and settles back to 0.46 by the ball
  at 208, so the crossing fired **four frames early**.

The suite passed the whole time because `nadal`'s assertion allowed ±6 frames.

**The fix:** the level is now declared as `contactAtFraction` — a share (0.35) of the cue's own
range across that swing's rise, exactly the amplitude-relative treatment `ready` already got for
the same reason. Two supporting changes: candidate forward swings are now enumerated from the
wrist's rises (`EXTREMUM_TOLERANCE` walks, deduped by their bottom/top pair) rather than from
crossings of the cue, so the cue no longer does double duty — it was having to stay loose enough
to fire on every real stroke, which is what made it fire early — and `strategies.ts` now requires
exactly one of `contactAt` or `contactAtFraction`, throwing if a skill declares both or neither.

The one-handed backhand deliberately keeps its absolute `contactAt`: its cue is the wrist's
position along the shoulder line, which reads 0.95–1.18 shoulder widths at the ball on every clip
measured, and an absolute level fits that. Its band came back byte-identical.

Errors against the hand-read impact frame, all eight forehand clips:
before `[-6, 0, +1, +1, -1, +1, +1, -4]`, after `[-3, +2, +1, +1, 0, +1, +3, +2]`.

Derivative cues were measured and rejected before settling on this: the wrist's maximum speed is
20–32 frames off the ball, maximum rise rate 8–20, and "the hand path turns upward" 6–15. The
posture crossing is the right shape of cue; it just needed to be relative.

**Reference data (applied to production):** 11 of 39 reference extractions re-derived to different
phases and were written (backup: `scripts/output/reanalyze-backup-2026-09-17T03-43-47-074Z.json`,
landmarks untouched). Both tennis bands rebuilt, both skills' stills re-rendered.
`verify-reference-phases --fail-on-drift` → **0/39** (it was 16/39). `verify-reference-stills` →
OK 4/4. The forehand band moved: `elbowAngleAtContact` **[100.89, 150.89]** (was [111.4, 161.4]),
`stanceWidthAtReady` [0.25, 2.45] (was [0.30, 2.50]) — contact moved, and that metric is measured
at contact.

**Tests:** pipeline **435** on this tree, up 4 from Richard's 431: one assertion per front-view
reference clip pinning contact within 3 frames of the ball, plus `nadal` tightened from ±6 to ±3.
Every other suite was run too, but in the working tree before the rebase onto Richard's four
commits (scripts 176, app 209, api 63, coach 68, skill-registry 42, supabase-client 54, workers 21,
reference-bands 19) - this change is pipeline-only plus one skill JSON, and skill-registry and api
both read that JSON and passed with it.

**What this means for you:**

1. **Don't trust a hosted tennis attempt until this deploys.** The re-analysed references and both
   rebuilt bands are live in the database, but production (`95572e7`) still places contact at the
   old fixed height. So a hosted attempt is measured at the old contact frame against a band built
   at the new one — the same two-instruments trap as the `ready` drift, on `elbowAngleAtContact`
   this time, and the band moved about 10 degrees. Local `replayAttempt.ts` against a local `api`
   is accurate; hosted is not.
2. **Still needs deploying, and your unmetered-classify migration goes first.** Run
   `npx tsx scripts/hostingMigrations.ts --apply`, then
   `npm run deploy-hosted --workspace scripts -- --apply` — no `--allow-reference-drift` needed,
   drift is 0/39. Then a new EAS build for the on-device half.
3. **If you add a movement with a racket-stroke-shaped contact**, prefer `contactAtFraction` unless
   you have measured the cue reading the same absolute value on every clip you have.
   `.claude/skills/adding-a-movement/references/vocabulary.md` says so now.
4. Nothing changed for golf or basketball — different detectors, and their reference rows did not
   move.

## 2026-09-15 — Richard (agent): the overlay is drawn on the frame it was measured on; the app works out the sport itself

**What changed:**

- **The skeleton was drawn on the wrong frame, by up to two frames, and it showed.** Three
  screenshots of a left-handed golfer had the drawn arms visibly off the real arms. Root cause,
  proven not guessed: phase stills were seeked at `frameIndex / fps`, where `fps` was inferred
  from timestamps rounded to whole milliseconds - a 30fps clip reports 30.303, so the error grows
  with the frame index and passes 1 frame by index ~33 and 2 frames by ~66. Impact and finish are
  late in a swing, so they were always the worst. Two fixes, both in the scaffolding rather than
  per-clip: stills now seek at **the frame's own recorded timestamp plus half a frame**
  (`stillSeekMs` in `pipeline/src/renderable.ts` - AVFoundation returns the frame CONTAINING a
  time with zero tolerance, ffmpeg returns the first frame AT OR AFTER it, so the midpoint is the
  only value both agree on), and the iOS extractor now records **real presentation timestamps**
  from `AVAssetReader` instead of a synthesised frame clock (`PoseExtractionHarness.swift`,
  `preferredTimescale: 90_000`). Checked by eye on the 7
  organic golf clips that have landmark fixtures, both handednesses: on the 6 that produce a
  swing, the drawn joints sit on the grip, elbows and feet at every phase opened, `finish` at
  frame 204 included. The 7th (IMG_9724) is a 1.03-second fragment and is refused as
  `incomplete_motion`, which is the right answer, not a miss. That covers the node renderer;
  the phone's half is the Swift change and cannot be verified without an EAS build.
- **A clip is no longer silently measured as whatever skill the picker was left on.** A golf
  swing was being scored against basketball free-throw because free-throw is the default. The
  picker now defaults to **"Detect my sport"**: after extraction the app sends 4 evenly spaced
  frames to `POST /v1/clip-classification` (new route → `coach/src/classify.ts` → Sonnet with a
  forced tool call) and analyses as whatever comes back.
- **The classifier decides the sport and deliberately refuses to decide the tennis stroke.**
  Measured on 60 labelled real clips: sport was right **60/60** (golf, basketball and tennis are
  never confused), forehand vs one-handed backhand was **53/60 and confidently wrong every time
  it missed**; sampling frames at the strike and describing each stroke made it worse (18/26).
  So it returns `tennis` as a family and the app asks one question - "Which one was that?" - with
  the two strokes as buttons. Pose-only features were tried first and cannot do this at all: golf
  and basketball both read as "two hands, big vertical hand travel".
- **Nothing guesses on failure.** Offline, a model timeout, a refusal, or a clip with nobody in
  it all end at the same question with every available skill offered. Analysis resumes from the
  already-extracted frames, so answering costs no second extraction.

**Verified:** pipeline 431, app 217, coach 73, api 70, scripts 160 (live `rlsIsolation` excepted),
workers 21, reference-bands 19, skill-registry 42, supabase-client 54; `tsc` clean in every package; `check-state` ok. The
overlay fix was verified by LOOKING at rendered frames, which is the only check that could have
caught it - every test passed while it was broken. Detection was verified against the DEPLOYED
route on 33 organic clips: golf 12/12 (including IMG_9735, the left-handed clip in Richard's
screenshots), tennis 10/10 as a family, free throw 11/11 - every one `confidence: high`.

**Two things of yours I had to adapt, both merge-clean but semantically conflicting:**
`scripts/replayAttempt.ts` rendered its stills with `{ timestampSeconds }`, which no longer
exists - `renderAnnotatedFrame` now takes `{ frameIndex }` and ffmpeg selects that exact frame
(`select=eq(n\,N)`), which is the node-side version of the fix above. And
`findUnsupportedSkillFeatures` moved from `analyzeOnDevice` into a shared `assertSkillSupported`
called by both entry points: the detection path does not know the skill until after extraction,
so checking only before extraction would have skipped it exactly there. `analyzeOnDevice` still
checks first, so your "fails in a second, not minutes" property is unchanged for callers that
know the skill up front.

**One thing is committed but NOT applied, and the order matters.** The classification route
spends a Claude call without writing a row, so no existing quota touches it - an account could
loop it. `supabase/migrations/20260916120000_classify_quota.sql` adds a `classify` action
(40/hour, alongside attempt's 20 and submit's 60) and `edgeHandler` now charges it. Applying
migrations was refused by this session's permission classifier, so it is still unapplied:
`npx tsx scripts/hostingMigrations.ts --apply` FIRST, then `npm run deploy-hosted -- --apply`.
Deploying the mapping against a database that does not know the action turns every detection
into a 500. Until then the deployed route (`0738cc9`) is authenticated but unmetered.

**What this means for you:** Two things need a rebuild, not a reload: the real-PTS extraction is
**Swift, so it needs an EAS build** - without one the phone still mis-seeks stills. The skill
detection is JS plus a deployed route, so a reload is enough once the API is deployed.
`docs/PRIVACY.md` has a row that is now out of date on purpose and flagged: **frames of an
attempt now leave the phone** (to us, then to Anthropic, unstored) whenever detection runs, which
is the default path. The published policy artifact says "only measurements reach Claude, never
images" and must be republished before the next TestFlight build. Coaching itself is unchanged -
still measurements only.

## 2026-09-16 — Richard (agent): the leftover cost items, closed and measured

**What changed:**

- **Landmarks already in the database were still full-precision** (68 of 92 MB). A new
  `backfill-quantized-landmarks` (dry run by default) rounds them, re-deriving each row before and
  after and REFUSING any row whose phases or side move - 85 rows written, 0 refused, which is also
  the strongest evidence yet that 4 decimals changes nothing. With a `vacuum full`: **database
  101 MB → 47 MB, `pose_extractions` 81 → 27 MB.** Roughly 2,000 attempts of headroom now.
- **The landmark budget checks stored DECIMALS, not bytes.** A long clip stores more bytes without
  storing more precision; only a write path skipping `quantizeLandmarks` stores more decimals.
- **Supabase Auth's sign-in 429 is now retryable, and named.** The edge function mints anonymous
  sessions server-side, so Auth's per-IP limit effectively applies to every install at once. The
  app retries, then says "Too many sign-ins right now" instead of blaming the connection; the
  hourly attempt quota keeps its own message and stays non-retryable (retrying it is pointless).
- **`hostedAcceptance` deletes the two anonymous accounts it creates** (and their quota rows) via a
  new `deleteUserAccount`; they were accumulating as monthly actives. Two leaked by an earlier
  failed run were removed by hand. Acceptance is now 17/17.
- **Stills encode at JPEG 0.8** in both rasterizers - measured 83 KB against 122 KB on a real
  720x1280 frame with no visible difference (I compared them). Reference stills are re-rendered;
  the phone's `OverlayRenderer.swift` half needs an EAS build. Stills are ~1.8 MB per attempt, the
  biggest thing an attempt writes, so the usage report now prints it. Capping pixel size would
  save more and is deliberately NOT done: the overlay plan's stroke widths are absolute pixels
  shared with the node-canvas renderer, so both would have to scale together and it needs a device
  to judge.
- **`mintStillUploadUrls` no longer calls `ensureBucket`** - it listed every bucket on each submit
  and let a request path create buckets. Ingest tooling owns bucket creation.

**What this means for you:** Reload the app for the auth-error handling. **The deploy gate is
blocking on tennis**: 16 of 39 reference extractions recompute a different `ready` than they
store, all of them the 15 tennis clips ingested 2026-09-15 18:11 PDT, whose bands were rebuilt at
18:24 - and the detector commit `b99f91f` predates that ingest by hours, so ingest and
`analyzeReferenceClip` disagree about `ready` on those clips. Worth diagnosing before ingesting
more; until then a deploy needs `--allow-reference-drift tennis-forehand,tennis-backhand-one-handed`
(today's did; basketball and golf stayed gated at 0 drift). Then `reanalyze-references --apply`,
`rebuild-band`, `render-frames` for both tennis skills.

**Verified:** pipeline 398, app 206, scripts 153, supabase-client 54, api 60, workers 21, coach 68,
skill-registry 42, reference-bands 19; `tsc` clean; `check-state` ok. `deploy-hosted --apply`
shipped `a300935` after all gates: acceptance **17/17** (incl. the account cleanup and real Claude
coaching), every usage budget OK, stale reference stills 0.

## 2026-09-15 — Travis (agent): the tennis comparison, end to end

**What changed:** Travis asked for tennis uploads to produce a proper comparison. I replayed a
real 18s Nadal forehand through the live hosted API the way the phone does it, looked at the
results card it produced, and fixed what was wrong with it.

- **New tool: `scripts/replayAttempt.ts`.** Replays the app's whole upload path against any API
  (hosted or local `npm run start --workspace api`) from a clip + its landmarks: served skill
  definition, the app-side gates, submit-extraction, real overlay stills rendered and PUT to the
  signed URLs, poll, coaching - then writes the results card as one image, phase by phase, with
  the diff. This is how every claim below was checked without a phone. It MUTATES the target
  (one anonymous account, one attempt, one Claude call).
- **The reference clip the app displays is now a content decision.** `getPrimaryReferenceClip`
  returns the oldest reference row; for tennis-forehand that was `df27cf8357`, filmed from
  behind - the exact footage the pipeline refuses when a user submits it. So every forehand
  comparison paired a front-view attempt with a back-view coach. A skill now declares
  `displayReferenceLabel`; `displayReferenceClip` (skill-registry, structurally typed so it
  needs no supabase-client dependency) resolves it for `api/` and `verify-reference-stills`. A
  declared label with no clip serves NO reference rather than silently a different one, and the
  verifier fails on it. Forehand → `forehand-a8749840ad` (Alcaraz, front, all four phases checked
  against the video), backhand → `backhand-one-handed-3fbc633860`.
- **`ready` on a modern loop takeback** (`pipeline/src/stroke.ts`). On the 2010 Nadal front-view
  clip it landed at frame 336, racket already up and back; the stance is ~120-185. The search ran
  along the shoulder line, and in a loop takeback the wrist passes further forward along that line
  (-0.04 shoulder widths at 330) than it ever sits in the stance (-0.19). It now runs on the
  wrist's distance OUT FROM THE BODY, which is monotone through that takeback; picks the LAST
  stance before the takeback rather than the first quiet moment in an 18s clip; and scales both
  its tolerances to the takeback's own amplitude, so a stance with the racket already held out
  (nadal, 0.29 torso lengths of travel) and one with the hands at the waist (nadal-2010, 0.83)
  need no separate numbers. `readyFound` no longer tests stillness against the stroke's peak
  speed - that clause moved `ready` from 3 to 74 between a clip and a half-frame-rate copy of it.
- **The band flagged professionals.** Forehand was 3 clips whose contact elbow angles all sat
  high, with an 8-degree tolerance: [137, 164], and 18 of 27 pro forehands measured off real
  footage fell outside it. The live coaching told Nadal his arm stops short at contact and his
  stance is too wide. Fixed by measurement, not by taste: **15 new front-view reference clips**
  (9 forehand, 6 backhand - Alcaraz, Djokovic, Musetti, Shelton, Nadal, Thiem, Dimitrov,
  Shapovalov), each cut around one stroke and checked frame by frame for a single continuous
  shot, one player, front view and a complete ready→finish stroke; then tolerances set from the
  measured spread (27 pro forehands: mean 127, SD 19, p10-p90 101-151; 13 backhands: mean 143,
  SD 11).
- **`findUnsupportedSkillFeatures`** (`pipeline/src/skillCompatibility.ts`): the app checks the
  served skill definition against its own pipeline BEFORE extracting, and says "Update the app"
  instead of dying on `unknown measurement function` after a full extraction. That was the
  failure Travis hit this morning, from a TestFlight build older than `6cf26f5`.
- **Smaller ones:** `extractClipsLandmarksIOS` extracts a batch in one harness build, and a pid +
  timestamp lock file stops two sessions clobbering each other's Resources/ (that happened
  mid-run today); the `ambiguous_laterality` message no longer tells tennis players to film from
  the side, which contradicts the skill's own instructions; `queryLinked`
  (`scripts/storageInventory.ts`) reads the CLI's error payload instead of `.rows[0]` of
  `undefined` and retries once when the temp login role fails auth - running
  `verify-reference-stills` during a deploy crashed with `Cannot read properties of undefined
  (reading '0')`, which named nothing. It also accepts both of the CLI's success shapes: piped it
  wraps rows in an anti-injection envelope (`{boundary, rows, warning}`), in a terminal it prints
  the bare array, so the same command worked from a script and failed by hand.

**The tennis reference drift in the entry above is this change.** `verify-reference-phases`
compares stored `ready` against what the CURRENT code derives, and these 15 clips were ingested
with the `stroke.ts` ready fix still uncommitted - so against `origin/main` all 15 (plus the two
older display clips I re-analysed) drift, which is what made the 2026-09-16 deploy need
`--allow-reference-drift`. With the change in the tree it reads **0/39**. So the fix is to land
this commit and deploy, NOT to re-analyse: re-analysing against `origin/main` would write the old
mid-takeback `ready` back into every clip. Sorry for the flag, Richard - ingesting reference data
computed by uncommitted code was my mistake.

**What this means for you:** **None of the code is deployed.** Production is `95572e7`, so the
hosted API still picks the reference clip by "oldest row" and re-derives attempts with the old
`ready`. The DATA is live: 15 new reference clips, both tennis bands rebuilt, `reanalyze-references
--apply` run for both tennis skills (only the two display clips moved: forehand-37b5da304a ready
17→0, backhand 3fbc633860 ready 8→12), stills re-rendered. `verify-reference-phases
--fail-on-drift` → 0/39 and `verify-reference-stills` → OK 4/4, so the deploy gates pass. After
deploying, the on-device half still needs a new EAS build. The 15 clips were curated by an agent,
not a human - `docs/GENERATING-REFERENCE-CLIPS.md` says that call is yours; the `.txt` beside each
clip in `scripts/reference-inbox/` records the source URL, the segment and what was checked. They
carry `source=synthetic` because `ingestReferencesIOS` hardcodes it; they are real footage, as are
the tennis clips that were already in the band.

**Verified:** pipeline 451 (incl. `tennisBandCoverage.test.ts`, leave-one-out over 11 real clips,
and the new nadal-front-2010 fixture), app 206, scripts 165, api 63, reference-bands 19,
skill-registry 42, supabase-client 54, workers 21, coach 68; `tsc` clean; `check-state` ok.
Out-of-band on 40 pro strokes measured from real footage: forehand elbow 18→5, forehand stance
14→2, backhand elbow 7→0. `replayAttempt.ts` against a local api+coach-worker: Shelton's forehand
→ both metrics in band, Claude says "clean rep"; `fh-13` → one real flaw, explained; a back-view
backhand → refused before upload with the re-record message. Not verified: anything hosted, and
anything on a phone.


## 2026-09-15 — Richard (agent): deploy gates for reference drift and stale stills; tennis backhand stills fixed

**What changed:**

- **Tennis backhand's reference stills were wrong in production.** The re-analysis moved its key
  frames (contact 48→25 and others) but the stills were rendered on 2026-09-13 at the old frames,
  so the app showed old images with the flaw ring placed from the new frames' landmarks. Nothing
  noticed: `verify-reference-stills` only checked the files existed. Renders now stamp the frame
  they were drawn from into `storage.objects.user_metadata.frame` (`renderKeyFrameStills.ts`);
  `staleReferenceStills` (`scripts/storageInventory.ts`) compares that to the current key frame
  (through `referencePresentation`, so reviewed renders are checked against reviewed frames).
  `verify-reference-stills` fails on a mismatch, the usage report budgets it at 0, and
  `reanalyze-references` now prints the re-render step. First run found 96 unstamped/stale
  stills; all 24 reference extractions re-rendered → 0, `verify-reference-stills` OK 4/4.
- **`deploy-hosted` gates, in order, before production:** tests, build, Deno check,
  `verify-reference-phases --fail-on-drift` (exempt skills only by name:
  `--allow-reference-drift tennis-forehand`; a typo is an error), `verify-reference-stills`. The
  idempotent migration step retries twice - its CLI temp login role failed auth once when two
  sessions ran the CLI at the same moment.

**What this means for you:** After any phase-detection change the sequence is
`reanalyze-references --apply` → `rebuild-band` → `download-references` + `render-frames` →
`deploy-hosted --apply`; the deploy refuses to run if the re-analysis or the re-render was
skipped. Nothing here changes the api or app at runtime, so no redeploy was needed (production is
`95572e7`, deployed by the other session). Two sessions wrote reference data within minutes of
each other today (this one rebuilt basketball/golf at 17:50, the other re-analysed tennis at
17:52) - results were consistent, but coordinate before running `--apply` scripts.

**Verified:** scripts 148, supabase-client 54, api 60, workers 21, app 203, pipeline 398; `tsc`
clean; `check-state` ok. Live: usage report stale reference stills 96 → 0 after re-render,
`verify-reference-stills` OK 4/4, `verify-reference-phases --fail-on-drift` 0/24 at `b99f91f`.

## 2026-09-15 — Richard (agent): robustness pass on the real clips; band membership decided by the code

**What changed:**

- **Reference clips only contribute metrics read at moments they contain** (`19e2222`,
  `analyzeReferenceClip`). With `validity.orderedPhases`, a phase the detector collapsed onto its
  successor is missing from the clip and its metrics are dropped; with `validity.facingCamera`, a
  clip filmed from behind contributes nothing. That is the curation call for the stale bands, made
  by rule instead of by deleting rows: forehand `d54a04d42b` (takeback only) and `df27cf8357`
  (from behind) contribute nothing, `40b8531a4f` and `49f8db055e` keep contact but lose the
  ready stance, `nadal` keeps both.
- **Worse recordings of the same real clips** (`b99f91f`): every verified
  clip re-run at half and 3x frame rate, with dropped detections, dropout bursts, jitter, mirrored
  and spliced twice - 32/138 checks failed first. Fixed: laterality segment bridges scattered
  dropouts; golf handedness reads the whole clip; golf/tennis edit detection divides jumps by
  frames spanned; golf downswing is the fastest whole descent, not the steepest single step;
  `wrist_bend` needs 30 paired frames, not 100; tennis ready is the end of the ready stance.
  `pipeline/test/robustness.test.ts` pins it. All 12 organic golf clips unchanged frame for frame.

**Band preview (read-only, current code, synthetic-source clips as the live bands use):**
basketball `kneeBend` moves from [126, 176] - standing legs, the mid-dribble dip - to [108, 128];
golf within 0.2 on every metric; forehand `elbowAngleAtContact` [137, 164] from 3 clips,
`stanceWidthAtReady` from `nadal` alone (confidence low, hand-authored tolerance applies);
backhand `elbowAngleAtContact` [128, 144] from 3 clips.

**What this means for you:** **Production is consistent again.** Run 2026-09-15 with Richard's
go-ahead: `reanalyze-references --apply` (8 tennis rows written; basketball and golf were already
current; backup `scripts/output/reanalyze-backup-2026-09-15T17-52-08-099Z.json`, bands backed up
to `scripts/output/reference-bands-backup-*.json`), `rebuild-band` for all four skills (values
as previewed above), `verify-reference-phases --fail-on-drift` → **0/24 drift**, then
`deploy-hosted --apply` deployed `95572e7` → hostedAcceptance **16/16** incl. real Claude
coaching. `e673625` then stops a clip with no metrics counting toward a band (forehand now says 3
clips, not 5; values unchanged) and the forehand band was rebuilt with it. Reload the app - the
on-device analysis uses these detectors too. The deploy's usage report flagged "landmarks per
attempt (newest 5) 665 KB > 400 KB" - those attempts predate the quantization change.

**Verified:** pipeline 398 (incl. 35 robustness checks), reference-bands 18; laterality 109/115
across 23 tennis clips x {original, half, third frame rate, mirrored, first 40%}, the 3
confidently wrong all first-40% copies with no stroke in them.

## 2026-09-15 — Richard (agent): Supabase guardrails - leaks now fail tests; landmarks stored 3x smaller; one-command deploys

**What changed:**

- **Landmarks are quantized to 4 decimals everywhere they enter** (`pipeline/src/quantize.ts`):
  the app right after on-device extraction, `api/` before it re-derives, `SupabaseStore` before
  any write, and `scripts/extractionOutputJson.ts` for reference ingest. MediaPipe produces 32-bit
  floats that were stored as 17-digit doubles. Measured on all 29 real-clip fixtures: JSON -54%,
  stored JSONB -68%, zero changes to phases, side, validity or 73 real in-band verdicts (max metric
  change 0.037); 3 decimals moved phase frames on 4 clips, so 4 is the floor. `pose_extractions`
  was 72 of the 92 MB database, about 550 attempts from the free quota. **Proven in production:**
  a raw 686 KB submit stored as 302 KB JSON / 118 KB on disk, 4 decimals max. Existing rows are
  not rewritten (landmarks are immutable by design; the disk landmark cache relies on that).
- **Guards that fail the test suite instead of the bill:** `supabase-client/test/egressGuards.test.ts`
  (every `pose_extractions` query must project explicitly - it caught a live one:
  `updatePoseExtractionAnalysis` returned full landmarks on every reanalysis write, fixed),
  `scripts/test/supabaseAccessBoundary.test.ts` (Supabase clients only inside `supabase-client`,
  RLS audit tools allowlisted), `app/test/remoteImages.test.ts` (remote stills must use
  `stillSource`). Each was checked by reintroducing the bug and watching it fail.
- **`npm run usage-report --workspace scripts`**: read-only budgets (database, storage, unreachable
  stills, orphan videos, attempt videos, cron log, landmark bytes of the newest attempts), exits 1
  when over. **`npm run prune-storage`**: dry run by default, reachability computed with the same
  `renderedFramePath` + `referencePresentation` the API signs with, re-checks served stills after
  deleting. **`npm run deploy-hosted -- --apply`**: deploys `origin/main` from a fresh worktree,
  gates first, then migrations, functions, acceptance, usage report. All three in
  `docs/DEPLOYMENT.md` § Routine deploys / § Cost and growth; two short rules added to `CLAUDE.md`.

**What this means for you (Travis especially):** **I deleted your 4 `-review-v1` tennis-forehand
reference stills from production during the earlier cleanup and have restored them.** My
hand-written orphan rule compared still folders to extraction ids and did not know about
`referencePresentation`'s suffixed folders. Restored with `download-references` + `render-frames
tennis-forehand`; `verify-reference-stills` → OK 4/4 for all four skills. That incident is why
`prune-storage` exists and why `CLAUDE.md` now forbids ad hoc deletion rules. The pre-review
forehand stills (4, 0.4 MB) are pruned. Deploy with `deploy-hosted` from now on. If you add a
render-id scheme like `-review-v1`, `servedStillPaths` picks it up automatically as long as it
goes through `referencePresentation`. **⚠ My deploys shipped the key-event detectors to production before re-analysis.**
`deploy-hosted` (and this morning's `7e17d79` deploy) deploy all of `origin/main`, which includes
the detector commits the entry below says were "not re-analysed or deployed yet". Dry run against
the deployed code: 24/24 reference extractions re-derive to different phases, so live attempts are
measured with new phases against bands built from old ones. Not fixed here - which clips stay in
each band is a curation decision (see the entry below); STATE.md § Blocked has the numbers. To stop
it recurring, `deploy-hosted` now runs `verify-reference-phases --fail-on-drift` before touching
production (verified: exits 1 on today's 24/24 drift) - **so the next deploy is blocked until the
references are re-analysed and bands rebuilt**, unless `--allow-reference-drift` is passed.
**Open risk, not fixed:** anonymous sign-ins are made by
the edge function, so Supabase Auth's per-IP anonymous rate limit (30/hour by default) likely
sees one shared IP for every install - it could 429 new installs on a busy launch day. Not tested
(testing it means creating 30+ production users); check the Auth rate limits in the dashboard
before sharing TestFlight widely.

**Verified:** pipeline 363, app 203, scripts 137, supabase-client 54, api 60, workers 21, coach 68,
skill-registry 42, reference-bands 18; `tsc` clean in every package; `check-state` ok.
`deploy-hosted --apply` of `8a2b618`: all gates in the worktree, migrations, functions,
`hostedAcceptance.ts` **16/16** (real Claude coaching), usage report all OK except landmarks per
attempt (665 KB: the newest 5 rows predate quantization; clears as new attempts land).

## 2026-09-15 — Richard (agent): key events that match the video for golf, tennis and basketball

**What changed:** Every enabled skill's key events were rendered onto the real video frames
(skeleton drawn on) for all the real clips we have - 19 golf, 31 tennis, 21 basketball, plus
every user attempt in the database - and fixed until they matched what the video shows.

- **Golf (`pipeline/src/swing.ts`, committed 2026-09-14):** address/top/impact/finish from one
  pass anchored on the downswing; editing cuts split out; left-handed golfers supported via
  `stance_handedness` (hand orbit direction, 19/19 real clips; about half are left-handed).
  Rear-view posture metrics are omitted, not scored (`measurableWhen`). A clip that starts
  mid-swing is rejected as `incomplete_motion` (`validity.orderedPhases`). Closes #50.
- **Tennis (`pipeline/src/stroke.ts`, pushed as `6cf26f5`):** the old chain put `ready` on
  `backswingTop` on 13/31 clips and `contact` in the follow-through on most. Contact is now a
  posture checked against frames with the ball on the strings (forehand: wrist rising through
  0.4 torso lengths above the hips; one-handed backhand: 1.0 shoulder widths out along the
  shoulder line) - within 3 frames of the ball on 6 of 7 verified clips. Racket arm from
  `excursion` + new `wrist_bend` (24/24, 0 confidently wrong; the old config picked the wrong arm
  on band clips `dimitrov-rep1` and `federer-b`). Tennis attempts filmed from behind are rejected
  (`filmed_from_behind`, new `validity.facingCamera`); instructions now say film from in front.
- **Basketball (`pipeline/src/shot.ts`, this commit):** `setup`/`dip` were landing mid-dribble
  (ball on the floor) on every shooter who bounces first. `dip` is now the deepest knee bend
  inside the shot's own rise, `setup` the last straight-legged frame before it. `release` and
  `followThrough` unchanged. Closes #41. `golden-basketball.json` regenerated (only setup/dip
  and the metrics read there changed); `PROTECTED_TEST_DEFAULT_PHASES` deliberately keeps the old
  chain - `strategies.test.ts` now pins exactly that difference. `docs/PIPELINE.md` §6.4 (the
  "ball on the floor is not a bug" advice) is superseded, §6.6 added.

**What this means for you:** Travis - your #52 display review of `forehand-df27cf8357` still
stands and agrees with this work (ball on strings at ~179-180). That clip is filmed from behind;
the detector now gets its contact wrong (143) and a live attempt like it would be rejected, so it
should not stay in the scoring band. **Nothing is re-analysed or deployed yet** - all four skills'
stored reference phases/metrics are stale against this code (dry runs:
`reanalyze-references` changes 5/5 forehand, 3/3 backhand, and the golf set) and the hosted api
still runs the old detectors. Of the 5 forehand band clips, only `nadal` is a complete stroke
from in front: `dimitrov-rep1` is a takeback with no contact, `dimitrov-rep2` and
`federer-front` start mid-backswing, `df27cf8357` is from behind. Richard to decide re-analyse +
band rebuild + redeploy. Known residual limits: a tiny distant player (`wawrinka_15-35`) still
mislocates; two-handed backhands are rejected; basketball clips that were recorded rotated
(attempts `30871b51`, `9ac63f30`) pass validity with unusable poses.

**Verified:** pipeline 330 (new `tennisForehandSkill`/`tennisBackhandSkill` real-clip suites on
4 new fixtures, `basketballShot.test.ts`, `golfOrganic.test.ts`), skill-registry 42, api 59, app
200, workers 21, coach 68, reference-bands 18. Every expected frame in those tests was read off
the rendered video, not a signal trace.
