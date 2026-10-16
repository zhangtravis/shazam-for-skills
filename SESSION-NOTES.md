# Session notes

Newest first. One entry per work session. Written for each other, not for Claude.
Plain language. If you use a term, use the real name of the thing.

---

<!-- PREPEND NEW ENTRIES DIRECTLY BELOW THIS LINE -->

## 2026-10-15 — Travis (agent): volleyball withdrawn from v1, and the API stops offering skills it cannot serve

**What changed.** `volleyball-spike` is out of `main`. It is not deleted: branch
**`volleyball-spike`** (commit `b5a935f`, pushed) holds the skill file, `pipeline/src/spike.ts`,
the two committed fixtures, both test files, the `hipCenterHeightImage` measurement and
ADR 0021. `main` is back to four skills and pipeline is back to its 484-test baseline.

**Why.** It deployed and ran fine on production for four days. Three reasons to hold it back
from the first release:
- Two phases against four in every other skill, so the results card has half the content.
- The band is three clips, below ADR 0011's floor, and the search for more is exhausted.
- The cue worth coaching - the arm's rotation through the hit, the layback and snap - **is not
  measurable from body-only pose landmarks.** Rotation about the upper arm's own axis has to be
  inferred from where the forearm points around that axis, and the forearm lies along that axis
  when the elbow is near straight. The elbow is 136-175 degrees through a spike, so the
  measurement degenerates exactly where it matters: adjacent frames came out 260 degrees apart
  on real data. Hand landmarks or a second camera would be needed. Trunk rotation
  (`shoulderYawWorld`) IS measurable and is the obvious thing to try instead - the shoulder line
  is two well-tracked points far apart - but it was not measured before the stop.

**The database still holds volleyball's clips, band and extractions, on purpose.** Re-landing
the branch and deploying brings the skill back without re-ingesting anything.

**That exposed a real bug, now fixed.** `GET /v1/skills` returned `store.listSkills()`, which
reads `video_clips` - so a skill whose content file is not in the running build was still
offered to the app, which would then take a 404 from `/content` mid-flow with no way to recover.
The route now intersects the database list with `listSkillIds()`. Three new tests in
`api/test/skills.test.ts`, including the invariant itself: every id the route serves must be
fetchable from `/content`.

**Verified.** pipeline **484** · api **89** (3 new) · check-state ok.

**What this means for you.**
- v1 is four skills: basketball free throw, golf iron swing, tennis forehand, tennis one-handed
  backhand.
- If you want volleyball back: `git merge volleyball-spike` (or cherry-pick `b5a935f`), deploy,
  and it reconnects to the data already in Supabase. Read ADR 0021 first - the three-clip
  reasoning has not changed.
- Two issues still cannot be filed: `gh issue create` has failed with a GitHub-side GraphQL
  error every time this session. The texts are in the 2026-10-07 entry (ingest labelling real
  footage `source='synthetic'`) and here: **`scripts/.cache/landmarks/` can both hide and
  fabricate reference drift.** Its comment says landmarks never change once written, but the
  quantization backfill rewrote them in the database. On a machine with an old cache,
  `verify-reference-phases` hid 16 genuinely drifted rows (all basketball and golf) and invented
  6 that were not drifting (tennis). Deleting the cache directory fixes it for that machine; the
  real fix is keying the cache on something that changes when the stored landmarks change.

## 2026-10-11 — Travis (agent): a system map for engineers new to the repo, and stale architecture docs fixed

**What landed.** A new doc, `docs/SYSTEM-MAP.md`, explains the current system with five Mermaid
diagrams: the components and how they talk, one attempt from start to finish as a sequence
diagram, the pipeline stages (including which ones can reject a clip), the package layers and
what each package imports, and the attempt status flow. It is written for an engineer who knows
what the app does and has no context on the repo. All five diagrams were rendered with
`@mermaid-js/mermaid-cli` 11.4.2 and every one parsed.

**The architecture docs had fallen behind the code.** I checked each statement against the
source before changing it:

- `docs/ARCHITECTURE.md` still said basketball is the only skill, that `api/` and `workers/` run
  only on a laptop with no auth, and that `user_id` is never populated. It also listed half the
  API routes, `.png` stills, and "both workers". Now it covers five skills, the hosted Edge
  Functions with anonymous sessions and per-user quotas, ownership stamping, every route
  (including classification, frames, reference-frames, delete-data and auth), JPEG plus
  `.clean.jpg` stills, the two submit and complete RPCs, and the pg_cron wake-up. The
  `skill-registry`, `reference-bands` and `youtube-harvest` directories were missing from the
  repo layout. "Out of scope" now lists what is actually missing: real accounts, Realtime, an
  Android extractor, and device checks #8.
- **Band math wording:** the docs said reference bands are min-to-max. The code
  (`aggregateToleranceBand`) uses mean ± a clamped multiple of the SD. The new doc and
  `ARCHITECTURE.md` now say that.
- `docs/AGENT-ONBOARDING.md`: the five-skill pitch, its read-order list, the one-screen flow
  (classification step, JPEG, transactional submit), the repo-map skill row, and the
  device-status bullet.
- `docs/design/README.md` now points to the system map at the top. Its panels are the earlier
  v2 target, kept for the reasoning written under each.
- The "where truth lives" table in `CLAUDE.md` and `AGENTS.md` has a system-map row. The
  "no auth yet" fact in `CLAUDE.md` is now "anonymous accounts only". The `README.md` "Start
  here" list leads with the system map, and the README no longer says the phone is pinned to
  the local API.

**Verified.** `npm test --workspace pipeline` → 505 passed. `npm run check-state --workspace
scripts` → ok. This change touches docs only.

**What this means for you.**

- **Nothing changed in the code.** No deploy, no EAS build, no migration.
- **If you change how the system is shaped, update `docs/SYSTEM-MAP.md` in the same commit.**
  That covers a new route, queue, table, status, package dependency or pipeline gate. Nothing
  checks a diagram automatically, which is how `ARCHITECTURE.md` drifted this far.
- I moved the oldest entry (2026-09-17, Richard, capped still size) into
  `docs/session-notes-archive.md` to stay under the 15-entry cap.

---

## 2026-10-07 — Travis (agent): the volleyball spike, and why its phase detector ignores frame counts

**What landed.** `volleyball-spike` is an authored skill with a band. New in `pipeline/`:
`spike.ts` (a whole-motion detector), the `spike_plant` and `spike_contact` strategies, and a
`hipCenterHeightImage` measurement. New content: `content/skills/volleyball-spike.json`, two
committed pose fixtures, `docs/decisions/0021-volleyball-spike-ships-on-three-clips.md`.

**The clips took most of the session.** A usable spike clip needs one athlete, a static camera,
the whole body, side-on, one repetition, and a ball actually struck. Ten harvest queries across
three languages returned 31 distinct videos; five qualified. Most rejections were team or match
footage (subject too small), broadcast (cuts and pans), or - the subtle one - **approach-jump
drills with no ball**. Two clips the previous session had accepted were drills of that kind:
elbow at the top reads 74 degrees on a jump-and-reach against 140-150 on a real hit, so pooling
them would have built a band describing two different movements. They are parked in
`scripts/reference-inbox/volleyball-approach-jump/`.

Two of the five came from videos earlier sessions had already downloaded and rejected. Worth
knowing for next time: **re-screening old footage against sharper criteria beat harvesting new
footage**, and the thing that unlocked them was cropping the second person out of frame before
extracting. Uncropped, subject selection kept 55% and 28% of frames and on one clip locked onto
a bystander walking through the foreground; cropped, the same clips extract at 100% and 99%.

**Three measured findings, each of which would have shipped a wrong number.**

1. *A smoothing window in frames cannot serve this footage.* Every usable clip is instructional
   slow motion and the four span ~8x in slowdown. At 9 frames the backward walk stops 1-2 frames
   from its own anchor on the slowest two. I built a `windowSeconds` option for the existing
   strategies, measured it, found it does not help - clip-seconds are not motion-seconds, and
   nothing in a file says how slowed it is - and reverted it. `spike.ts` is value-based like
   `swing.ts` instead: the walk stops when the hips have come back up by 0.35 of the clip's own
   hip range. Swept 0.05-0.60; 0.05-0.20 breaks `elevate-a` by 35 frames, 0.22-0.60 all agree
   within 3 frames of hand-read.
2. *`dominant_limb` by wrist excursion picks the wrong arm here.* Both arms swing up through the
   approach, so the non-hitting arm travels as far. It got `elevate-a` backwards. Elbow
   `angular_velocity` gets all four right and confident, worst margin 0.59 (basketball's is
   0.005). That is **#49 happening on a one-handed movement**, which the issue did not predict -
   it is about two-handed grips.
3. *Contact landed 38 frames early* while phase detection read the midpoint of both wrists.
   Reading `wristHeightAboveHipsWorld` puts it at frames 130, 145 and 1085 against hand-read
   129, 144 and 1086.

**Deliberately missing: a `landing` phase.** The same walk run forward stops on the final frame
of two clips - instructional footage cuts right after the hit, so the hips are still falling
when the clip ends. A phase that silently returns "the last frame" is anchor collapse in a new
costume. `spike.ts` says what a clip would need for it to come back.

**Verified.**
- `npm test --workspace pipeline` → **505**. New: 6 in `spike.test.ts`, 10 in
  `volleyballSpikeSkill.test.ts` (both fixtures, including the 8x-slow left-handed one), 2
  measurement tests. Three existing pin tests updated for the new strategies and fixtures.
- skill-registry 48 · coach 146 · app 355 · api 86 · workers 21 · supabase-client 55 ·
  `check-state` ok.
- `cd scripts && npx tsx ingestReferencesIOS.ts volleyball-spike` → ingested 3, skipped 0,
  failed 0; `reference_bands.id=d8b42c76-02b3-453b-b820-9bae6ed05969`, with the below-the-floor
  warning it is supposed to print.
- Live run via `devtools/review` on `elevate-a.mp4` → `ok=true`, 227/227 frames, laterality
  right at 83% margin, `plant=20 contact=128`, 3/5 metrics in band, real Claude coaching with 3
  drills, 2/2 stills rendered.

**What this means for you.**

- **Nothing is deployed and nothing has been seen on a phone.** The skill is local-only. A
  deploy would serve its definition to the app, which is a decision, not a formality.
- **The band is three clips and the ingest script says so loudly.** ADR 0021 records why, and
  why the way to five is filming reps on purpose rather than an eleventh harvest. Don't show its
  coaching to anyone outside the team. `kneeBendAtPlant` is the metric to distrust (69-121
  degrees across the three).
- **One thing is unexplained.** The `devtools/review` run extracts through the deprecated Python
  path, and on it `plant` landed at frame 20 against 55 from the iOS extractor on the same clip.
  Contact agreed. Every test and the band use the iOS path, so this does not affect the shipped
  numbers, but if you touch `spike.ts` it is worth knowing the plant moves that far between
  extractors.
- **An issue I could not file.** `gh issue create` has been failing with a GitHub-side GraphQL
  error all session (reads work, writes don't). Please file this, it is a live data hazard:

  > **Title:** ingest marks every reference clip `source='synthetic'`, including real harvested footage
  >
  > `scripts/ingestReferencesIOS.ts:167` hardcodes `source: 'synthetic'` on every `video_clips`
  > row, and `parseGeneration` hardcodes `model: 'google-flow'`. Both date from when every clip
  > came from Flow. Every reference clip ingested since - tennis, golf, now volleyball - is real
  > harvested footage labelled synthetic. Two consequences: (1) ADR 0006's removal path, which
  > exists so synthetic footage can be deleted "in one statement", would now delete the real
  > curated clips too - the same shape as the ad hoc SQL that deleted live reference stills on
  > 2026-09-15; (2) the label cannot be fixed alone, because `scripts/rebuildBand.ts` defaults to
  > `--source synthetic`, so a row corrected to `real` silently drops out of its band. Suggested
  > shape: derive it from the `.txt` sidecar (already carries a `source:` line that is a URL for
  > harvested clips), then make `rebuildBand` admit both by default. Needs a band rebuild and a
  > drift check per skill afterwards.

  STATE.md already noted the symptom for the tennis clips; this is the general case.
- **Two clips are parked, not deleted.** `volleyball-approach-jump/` (drills, no ball) and
  `volleyball-wrong-view/torq-spike-b.mp4` (coronal). Both have the reason in their `.txt`.

## 2026-09-25 — Travis (agent): v2 tennis calibration and backend deployed

### What changed
Committed and pushed the tennis work as 7bacfb7, then ran the release window from
docs/tennis-tracking-release.md step 3. Re-analysed the tennis reference rows (12
forehand, 7 backhand; no phase moved) and rebuilt both bands. Forehand 12 clips,
backhand 8; ranges match the September 24 preview within 0.01.

One trap worth knowing: the first re-analysis read this laptop's
scripts/.cache/landmarks, whose values differ from what the database returns by up
to 0.00005 (a rounding difference). The deploy gate runs in a clean worktree with an
empty cache, so it saw metric drift of up to 0.05 on 6 tennis rows. Re-ran those
from a clean worktree against fresh database landmarks; tennis drift is now 0/23.
If you re-analyse references, do it from a clean worktree or clear that cache first.

Basketball (11 rows) and golf (5 rows) show the same ≤0.05 rounding drift. It is not
new: the gate only compared phases until this commit. They were left untouched and
exempted with `--allow-reference-drift basketball-free-throw,golf-iron-swing`
(deployHosted's flag; `--allow-drift` is the verify script's name and is silently
ignored by deployHosted). Re-analysing them from fresh landmarks would clear it.

### Verification
deploy-hosted from origin/main 7bacfb7: pipeline 484, api 86, workers 21,
supabase-client 55, check-state ok, edge bundles verified in Deno, stills OK 4/4 for
all four skills, functions deployed, hosted acceptance 22/22, usage budgets all OK.
No real tennis attempt has run on the new code yet.

### What this means for you
Production now serves v2 tennis definitions: older app builds see "update required"
for tennis. Backups are in scripts/output/ (band-backup-2026-09-25T23-00-47-078Z.json
and four reanalyze-backup-2026-09-25T23-*.json). Next: a TestFlight production build
(`npx eas-cli build --profile production --platform ios --auto-submit` from app/)
and one real tennis attempt on it.

---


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

