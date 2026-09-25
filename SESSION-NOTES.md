# Session notes

Newest first. One entry per work session. Written for each other, not for Claude.
Plain language. If you use a term, use the real name of the thing.

---

<!-- PREPEND NEW ENTRIES DIRECTLY BELOW THIS LINE -->

## 2026-09-25 — Travis (agent): hosted replay of IMG_1021 (approved)

### What changed
With Travis's approval, replayed the restored single-person extraction of IMG_1021
against the hosted API with `scripts/replayAttempt.ts`. Accepted on the phone-side
checks and on the server: attempt b3897c61-11eb-4edf-9b62-a0829ad840bc completed,
right-handed, phases ready 24 / backswingTop 37 / contact 50 / finish 55. Three of
four metrics in band; followThroughHeight 1.83 is above [1.07, 1.47]. Real Claude
coaching: "bring that finish down and out toward the net instead of up." The
comparison sheet shows the right person and matching phase stills.
Also added `/mac-reference-harness/Resources/` to .gitignore: it is the staging
folder iosExtraction.ts wipes every run and held 235 MB of untracked raw clips.

### Verification
Replay output above; pipeline 484 and app 355 tests pass; check-state ok.
This ran against the legacy v1 production definitions and bands, so it proves the
restored phone path, not the pending v2 tennis calibration.

### What this means for you
One anonymous attempt now exists in production. Nothing deployed or committed.
Still outstanding: physical iPhone check, commit, then the v2 calibration release
in docs/tennis-tracking-release.md.

---


## 2026-09-25 — Travis (agent): restore stable phone extraction for forehands

### What changed
Travis reported existing forehands rejected in the new development build. Compared
18 committed tennis fixtures through the old/current pipeline with production v1
definitions: no newly rejected accepted fixture. Then freshly extracted all 15
phone forehands twice with the same full model and iOS harness, changing only
numPoses 1 vs 3. IMG_1021 is accepted with 1 and rejected as incomplete_motion with
3. MediaPipe's graph enables smoothing only for one pose; asking for more people
changes the measurements even if only one person appears.
Restored phone uploads to the stable four-argument `extract` method. Multi-person
native methods and supervised tooling remain, but automatic phone selection is
deferred until its measurements are validated. No validity threshold changed.
Removed the now-unnecessary requirement that a phone binary expose extractMulti.

### Verification
Added paired real iOS data in extraction-tennis-forehand-1021.json and a phone-path
regression test: failed before the fix, passes afterward. App 355; pipeline 484 tests
passed; app TypeScript passed. One concurrent pipeline run hit its existing 5-second
Nadal stress-test timeout; rerunning without other test workloads passed normally.
IMG_1045 remains ambiguous_laterality with both extraction modes, so this does not
claim every rejected clip is now accepted. Hosted replay was NOT run: automatic
approval review requires explicit permission to upload this private clip's pose data
and phase images. Approval requested separately. No new production data was created.
Local diagnostic runs are in /private/tmp/tennis-rejection-{one,three}; prior harness
media/results were backed up before extraction. No development server was restarted.

### What this means for you
Reload the development app and reselect the video to clear cached extraction; no
new native build or backend deploy is needed for this correction. The successful
September 24 development binary already has the four-argument method. The planned
v2 tennis/reference-band rollout is still separate and undeployed. Changes are local
and uncommitted. See docs/tennis-tracking-release.md for the updated release scope.

---


## 2026-09-24 — Travis (agent): tracking/tennis release compatibility

### What changed
Preserved the native four-argument `extract` bridge; new multi-person callers use
`extractMulti` and fail before decoding if the installed native binary lacks it.
Preserved original `stroke_*` behavior and gave the fixed-shoulder-line detector
explicit `stroke_*_v2` names. Saved production v1 declarations as regression fixtures;
real Nadal/Federer clips reproduce their original phase indices. Missing v2 signals
still fail loudly. The reference deployment gate now compares metrics as well as
phases and treats unreadable/missing calibration as blocking.

### Verification
Pipeline 484; app 353; API 86; skill registry 48; reference bands 19; coach 146; workers 21;
Supabase client 55 tests passed. Scripts 186 passed (excluding live row-level-security tests). App/scripts/pipeline TypeScript
checks passed. Edge bundles built and the Deno runtime smoke check passed.
Hosted read-only reanalysis: 19/39 changed metric rows, zero moved phase rows;
the strengthened deploy gate correctly refuses this stale calibration. In-memory
band preview: forehand 12 qualifying clips, backhand 8. Stored preview and old bands
in ignored `scripts/output/tennis-release-preview-20260924.json`.
Local native compile stopped in ExpoModulesJSI: Swift tools 6.2 required, selected
Xcode 16.2 supplies Swift 6.0. Cloud development build a26c933f-8e49-4248-8790-76cd9d06a550 FINISHED successfully
using the cloud toolchain. Physical iPhone validation remains outstanding.

### What this means for you
These edits are local and uncommitted; existing staged work was preserved. Nothing
was pushed or deployed and production reference data was not modified. This includes
shared tracking first explored on volleyball, not a volleyball movement definition.
Use `docs/tennis-tracking-release.md` for native build and calibration rollout order.
Old native installations need a rebuilt app; old apps will request an update when
new tennis definitions are deployed. Do not deploy against the current stale bands.

---


## 2026-09-22 — Travis (agent): local main pulled; unfinished work restored

### What changed
At Travis's request, pulled local main from `9b17b25` to `a59a0b7`.
Backed up all 67 changed/untracked files plus both patches and index-file snapshots at
`/private/tmp/shazam-before-main-pull-20260922`; retained the named pre-pull stash.
Restored all pre-existing work and the exact list of 14 staged files. The pipeline index
keeps the newly merged ghost export, staged subject export and unstaged poseGlitches export.
Resolved STATE and session/archive conflicts by preserving both histories and distinguishing
deployed results code from uncommitted phone-footage analysis changes.
The two formerly untracked design documents were older drafts; current committed versions
are retained, with both old drafts preserved in the backup. Other source/media files match
their pre-pull bytes, apart from the intentionally combined pipeline export file.

### Verification
`npm test --workspace pipeline` → 480 passed on the combined local tree.
App (with isolated Swift module caches) → 351, API → 86, skill registry → 48,
scripts (excluding the live row-level-security suite) → 179 passed.
Staged file list matches the backup; no unmerged paths or conflict markers remain.
README describes the local build implications. STATE was compacted to retain its line cap.

### What this means for you
Local main is now current with origin/main, but still includes the unfinished work it had
before pulling. No local edits were committed or pushed and nothing was deployed.
EAS builds from this folder include those local changes; a clean main checkout builds only
the approved release. The phone-footage work's existing reference-reanalysis/band-rebuild
requirement remains in STATE. This supersedes the prior note that local main was behind.

---


## 2026-09-22 — Travis (agent): approved comparison UI integrated into main

### What changed
Travis approved the UI and explicitly requested merging it into main.
Fast-forwarded current origin/main `9b17b25` to the reviewed results branch `3cc3081`
in clean integration checkout `/private/tmp/shazam-results-main-merge`.
This includes the comparison UI, concise coaching, clean-media API, reference renderer,
and clean-image account deletion already deployed from `00871f6`.
Updated current README, STATE and deployment notes to remove the unmerged-source warning.
No additional production deployment or app binary/update was performed.

### Verification
Fresh tests on the integrated tree:
`npm test --workspace pipeline --workspace coach --workspace api --workspace workers --workspace supabase-client --workspace skill-registry --workspace reference-bands`
→ pipeline 441, coach 146, API 86, workers 21, storage 55, registry 45, reference bands 19 passed.
`SWIFT_MODULECACHE_PATH=/private/tmp/results-swift-cache CLANG_MODULE_CACHE_PATH=/private/tmp/results-clang-cache npm test --workspace app` → 351 passed.
`npm test --workspace scripts -- --exclude test/rlsIsolation.test.ts` → 171 passed / 3 skipped.
The live row-level-security suite is intentionally excluded from merge verification.
`npm run check-state --workspace scripts` and `git diff --check` are the final push gates.
Travis's UI approval is user validation; this merge adds no native-device automation proof.

### What this means for you
Main now includes the backend source currently in production, so routine deployments retain it.
The primary local checkout still has unrelated staged and unstaged work: it was not stashed,
reset, advanced or committed. Its local main remains at `9b17b25`; reconcile those in-progress
edits before updating that checkout to the new origin/main. The original results worktree
is preserved for local testing. Oldest session entry moved to the session-notes archive.

---

## 2026-09-21 — Travis (agent): worktree backend deployed to production

### What changed
Travis canceled local-backend setup and explicitly requested production deployment.
Stopped the results Expo server; no local API or worker remains running.
Deployed isolated source `f2911b4`, followed by cleanup fix `00871f6`, to
`oshmuikxslystkvdomff`: API v22 and coach-worker v21, both ACTIVE.
The API now supports clean comparison photos/confidence; coaching includes concise
word budgets and phase cues. Uploaded 16 clean display-reference JPEGs for basketball,
golf, forehand and one-handed backhand. Existing annotated reference images are unchanged.
No schema, configuration, secret or historical coaching changes were made.
Previous function sources were downloaded to `/private/tmp/shazam-production-backup-20260921`.

### Verification
`HOSTED_API_URL=https://oshmuikxslystkvdomff.supabase.co/functions/v1/api node --import tsx scripts/hostedAcceptance.ts`
→ **22/22 passed**, including real `source: claude`, clean uploads/readability, owner isolation,
and actual clean-file deletion; temporary users and attempt removed.
All 16 clean reference downloads succeeded. Reference phase drift 0/39; existing stills 4/4
for all four skills. Pipeline 441, API 86, workers 21, coach 146, storage client 55,
registry 45, scripts 171 passed / 3 skipped (live RLS suite excluded); Deno runtime passed.
Initial hosted test revealed four orphaned 70-byte clean fixtures after delete-my-data.
Reproduced with live storage inventory, fixed with a failing-then-passing unit test,
removed those exact four test objects, and repeated hosted acceptance successfully.

### What this means for you
Production coaching and clean-image support now work with the worktree UI. Run only Expo
against production to test on iPhone; record a new attempt for clean athlete photos.
**Main is unchanged and lacks this backend rollout. Integrate these commits before the
next origin/main deployment or it will revert the changes.** No app binary/update was shipped.
Physical iPhone capture/render/playback still needs the user's check.
The deployment plan and root README describe the rollout. Oldest session entry archived.

---

## 2026-09-21 — Travis (agent): comparison-first results with circles and pose overlays — worktree only

### What changed
Built the approved paired-photo design in `/private/tmp/shazam-results-ui-brainstorm`,
branch `codex/results-ui-brainstorm`, based on the earlier feedback-redesign branch.
Each body has its own pose; the selected coaching phase supplies the cue and priority joint.
The pose toggle, enlargement and selected-phase breakdown work together. Local video replay
is optional inside the breakdown. Desktop cards are capped; smallest phones use two rows of tabs.

Clean companion images are uploaded during capture and persisted retry, and reference rendering
saves a clean JPEG before drawing annotations. Opt-in application programming interface (API)
responses supply clean signed URLs and joint confidence; legacy responses remain compatible.
Storage cleanup retains both versions. README and the implementation plan document rollout.

### Verification
Pipeline 441, app 351 (including Swift checks), API 86, storage client 55, focused scripts 35
passed. App/API/scripts TypeScript passed. Real photos and landmarks rendered in the actual Expo
screen through a local fixture API: browser interactions passed and screenshots were inspected
at 320/390/768/1280px. Fixture coaching is sample copy, not a new assessment.
Commands and rollout limitations: `docs/design/results-ui/implementation-plan.md`.

### What this means for you
Nothing changes on main or production. No merge, push, cloud write or deployment was performed.
Before release, deploy the compatible API, render clean reference companions, and ship the app.
Old annotated attempts remain viewable but cannot hide baked-in pose. Physical iOS capture,
upload and playback remain unverified. No issue number was supplied; issue lookup was unavailable.
The oldest session entry was moved to `docs/session-notes-archive.md` to retain the 15-entry cap.

---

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

---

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

---

## 2026-09-18 — Travis (agent): phone footage measured the way the reference is

Not committed, not deployed. The goal was pose accuracy, like-for-like comparisons, and
phases that land on the moment they are named for.

### How I looked at it

Extracted all 15 phone forehands and 8 phone backhands in `test_vids/` with the production iOS
extractor (`npm run extract-clip --workspace scripts`). I ran each through `analyzeAttempt` and
then checked every refusal and every phase against the video: contact sheets, skeleton overlays
with left and right coloured differently, and per-clip frame strips around contact.

### What was wrong, and what changed (all in `pipeline/`)

1. **"Filmed from behind" read the whole clip.** IMG_1039 is a front-view stroke, then the player
   turns and walks away for two thirds of the clip. The facing check now runs over the motion,
   first to last ordered phase (`motionFrames`, `validity.ts`), after phase detection. The
   reference band applies the same rule, which is how the front-view Djokovic clip
   `forehand-fb823fce9b` stopped being excluded.
2. **Across-body travel cancelled itself out.** A forehand moves the wrist across mostly by turning
   the trunk, and `stroke.ts` measured along each frame's own shoulder line, which turns too.
   IMG_1015 swept 3.2 torso lengths across the image and read 0.49 shoulder widths, under the 0.5
   floor, so its only stroke was refused. It now measures against the shoulder line at the bottom
   of the swing, using two new world signals (`wristForwardOfShoulders`, `shoulderYawWorld`).
   Across every tennis fixture, real strokes read 0.80-2.90 and non-strokes 0.00-0.49, so the
   floor is now 0.65.
3. **One-frame MediaPipe glitches.** 6 of 23 phone clips have exactly one frame where the
   skeleton folds into a vertical line, hips at the knees, usually at the top of the finish.
   `stroke.ts` read it as an editing cut. `dropPoseGlitches` marks it undetected in both
   `analyzeAttempt` and `deriveRenderableClip`. It matches 0 of 7,221 fixture frames.
4. **Comparisons with a noisy or camera-dependent instrument.** At contact on phone footage the
   elbow angle jumps 30-45° between frames 33ms apart (148, 105, 126). Tennis elbow metrics now
   read the median over ±1/30 s (`sampleRadiusSeconds`, a new optional metric field that the
   registry validates). `followThroughHeight` was image-space, which §5.1 of `docs/PIPELINE.md`
   forbids for reported numbers. It read ~0.1 higher on the elevated broadcast references and the
   same on eye-level phone clips, so it moved to world space (`wristHeightAboveHipsWorld`).

Result: 7/15 phone forehands accepted before, 8/15 after. The other 7 genuinely open or end
mid-stroke (checked by eye), and each now gives that reason. `verify-reference-phases` shows
**0/39 drift**.

### Measured and deliberately not changed

- **MediaPipe `heavy` instead of `full`.** Same 15 clips: ~15% less foot jitter, but no better
  decisions (4 fixed, 2 newly broken, `ready` placed on mid-takeback frames) and ~3x slower on a
  phone. It would also mean re-extracting every reference. Staying on `full`.
- **Contact is 1 frame early on 4 of 7 phone clips** (within 1 on all). A real-time amateur swing
  covers 0.2-0.4 of its rise per frame, so 30fps is the floor. Raising the 0.35 level moves the
  flat-path `nadal` contact late. The fixed-shoulder-line signal was tried as a contact cue and
  is worse.
- **`followThroughHeight` is out of band on 6 of 8 phone forehands.** That's real: these finishes
  end with the arm straight up, and the pros wrap over the shoulder. World space made the gap
  larger, not smaller.
- **The "one-handed backhands" in `test_vids/backhand` are two-handed.** No skill covers that
  yet, so every one is refused, but some of the messages say "filmed from behind" instead of
  naming the stroke.

### What this means for you

- **Deploy needs a band rebuild in the same sitting.** Run `deploy-hosted`, then
  `reanalyze-references --apply` and `rebuild-band` for both tennis skills. Until then the live
  bands hold single-frame elbows and image-space follow-through. Phases did not move, so the
  drift gate passes either way, and it will not catch a skipped rebuild. Would-be bands, computed
  read-only: forehand contact [100.9, 150.9] → [105.7, 155.7], n 11 → 12; follow-through
  [1.07, 1.47] → [0.97, 1.37]; backhand within 0.1.
- **Deploy the API before any app reload.** An older app meeting the new definition says
  "Update the app" for tennis (new measurement names). A newer app meeting an old API throws
  after extraction.
- **Basketball and golf are untouched.** No `facingCamera`, no new fields, same phases.
- Two new real-phone fixtures: `real-clip-tennis-forehand-phone-1015.json` and `-1039.json`.
- The staged subject-selection work is still uncommitted and shares `pipeline/src/index.ts` with
  this change.

---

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

---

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

---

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

---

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
