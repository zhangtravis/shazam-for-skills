# Session notes

Newest first. One entry per work session. Written for each other, not for Claude.
Plain language. If you use a term, use the real name of the thing.

---

<!-- PREPEND NEW ENTRIES DIRECTLY BELOW THIS LINE -->

## 2026-11-12 (late) — Travis (agent): server tracking ~6x faster, a real progress bar, and a no-person bug fixed — deployed

**Deployed 2026-11-13.** `deploy-hosted --apply` from `9cdea78`: every production step ran, acceptance 21/22 (the one failure is still the invalid Anthropic key). The live tracking check on an ffmpeg 1080p copy of IMG_1015 then came back `no_person`: FFmpeg pads each decoded row (1080 px = 3240 bytes, stored in 3264), `video.frames()` made arrays contiguous only when rotating, and MediaPipe read the padded rows as noise (1/171 frames; 171/171 once packed). It predates today's change (1.0.0 streamed the same arrays) and hits any portrait clip stored without a rotation flag; iPhone originals carry one, which is why phone attempts worked. Tracker 1.1.1 packs every frame; redeployed from `c129010` (acceptance 21/22 again). Live tracking check on the same 1080p clip: 9/10 (only the coaching key), `tracking +15.0s -> analyzing +44.5s -> complete +48.1s`, progress `0% -> 21% -> 30% -> 32% -> 32% -> 80% -> 92%`, 21.6 GPU seconds (download 1.9, decode 2.2, body 3.8, load 6.7, objects 6.4, upload 0.6). The bar waits at 32% while OWLv2 loads; recalibrate `STAGE_WEIGHTS` from these numbers next time the tracker deploys.

**Why.** Travis's phone forehand took about 2 minutes from upload to `complete`, and "Tracking your swing" showed no progress.

**Measured first.** Modal's logs for that attempt (`2236e2d6`, 105 frames, 96.6 GPU seconds) put 87.5 s in OWLv2. Two one-off A10 profiles showed why: OWLv2's preprocessing (pad, blur, resize) ran on the CPU at 433 ms a frame; the GPU forward pass was 146 ms. Details and tables: `tracker/README.md` § Speed.

**What changed.**
- Tracker 1.1.0: OWLv2 preprocessing on the GPU (5 ms a frame, same pixels to 1e-6), ball and racket scored in one forward pass, float16 (27 ms a frame), and the clip decoded once instead of twice. A 245-frame 1080p clip now tracks in 13.9 s on the A10 (about 190 s before), plus about 8 s of cold start, which is now its own `load` stage.
- Detections against 1.0.0 on 64 frames of three clips: presence identical, confidence within 0.013; on one clip, 4 racket frames picked the other of two boxes tied within 0.02.
- The job report has `stageSeconds` (download, decode, body, load, objects, upload); the api logs it on every callback.
- Progress bar: the tracker posts `{status: "progress", stage, fraction}` to the existing callback URL about once a second. The api stores it in the new `video_clips.tracking_progress` (migration `20261113120000`, one nullable column) only while the attempt is `tracking`, answers 200 (a 204 would wake the coach worker every second), and the attempt view returns `trackingProgress`. The app shows "Starting the GPU…" until the first report, then "Tracking your swing… n%".
- `hosted-tracking-acceptance` now also checks "the tracker reported progress while tracking" and polls every 2 s like the app.

**Verified.** tracker 242 passed, 8 skipped (GPU-only); api 165; app 439; supabase-client 98; scripts 340; pipeline 508 + 2 todo; workers 21; skill-registry 64; check-state ok. The A10 timings came from `modal run` profiles of this code, not from the deployed app.

**Not done yet.** What happens in the ~15 s between the tracker's callback and `complete` (coaching) was not examined. Loading OWLv2 in a thread during decode/body saved only 2.7 s, so it was left out; Modal memory snapshots are the next candidate for the cold start.

**What this means for you.**
- Richard: one additive column on `video_clips`. The tracker callback route now also receives progress events (`status: "progress"`, answered 200).
- Reference tracks (Task 11, still not run) will come from tracker 1.1.1; anything tracked with 1.0.0 or 1.1.0 is a different instrument.
- The phone needs only a JS reload for the new bar, no EAS build.


## 2026-11-12 — Travis (agent): server tracking merged, deployed and proven on a phone forehand

**Deployed (later the same day).** Merged to `main` (`997fe0e`, fast-forward) and deployed with `deploy-hosted --apply`. Fresh tracker secrets were set on Modal and Supabase together. The deploy gate first stopped on 16 basketball/golf reference rows whose stored metrics predated the 2026-09-16 landmark rounding (≤0.03°, the same drift on the pre-merge commit); `reanalyze-references --apply` plus `rebuild-band` for both skills cleared it. `hosted-tracking-acceptance` on phone clip IMG_1015: upload → tracking → `complete` in 193 s, 8/9 checks. **The one failure, in both acceptance runs, is coaching: the Anthropic API key is invalid**, so every live coaching card is the fallback until someone replaces it (STATE.md, Blocked). Modal usage this month: $0.44 metered, $0 billed. An EAS development build for the phone was started.

**Earlier the same day: the branch, as reviewed before the merge.**

**What changed.** Plan 1 of the whole-video redesign (`docs/superpowers/plans/2026-11-11-server-tracking.md`) was built task by task on branch `worktree-server-tracking`, every task reviewed. Part of it was written by Travis's Codex session in the same worktree (Tasks 9–12 drafts, the A10 switch, Task 11 tooling) and then reviewed and fixed here. On the branch:
- `tracker/`: a Python tracker that runs MediaPipe Pose plus object trackers (OWLv2 by default) on a Modal A10 GPU, with a labelling tool and accuracy scoring (`tracker/eval`).
- API routes for video upload, `submit-video`, a secret-checked tracker callback and `phase-frames`; percent-encoded paths are refused so the quota meter cannot be bypassed.
- Tennis contact measured from the ball meeting the racket (`ball_contact`), falling back exactly to the old pose detector when the ball is not seen.
- Two-step reference re-tracking (`npm run track-references`): a dry run tracks once and writes nothing; `--apply --run <id>` writes exactly the reviewed tracks with no GPU; every GPU spend needs `--confirm-spend`.
- The app uploads the full video (shrunk to 1080p over 45 MB) and draws stills from the server's seek times. A failed attempt retries as a new attempt.
- A hosted acceptance check for the new path: `ACCEPTANCE_TRACKING_CLIP=<clip> npm run hosted-tracking-acceptance --workspace scripts`.

**Already in production:** migration `20261112120000_server_tracking` (backward compatible; `rlsIsolation.test.ts` 13/13 against hosted).

**Verified.** app 436 · pipeline 508 + 2 todo · api 158 · supabase-client 95 · skill-registry 64 · workers 21 · scripts 317 (live RLS excluded) · tracker 211 · check-state ok. Delete-my-data now also removes a user's tracks objects and uploaded videos, attempt rows only. Known gap: a GPU job still running when someone deletes their data can upload its tracks afterwards; the Task 13 prune sweep must catch that orphan.

**Not done yet.** Task 11's live run (re-track every reference, a person reviews every phase move, rebuild bands); Tasks 4–5 (someone labels about 150 frames, then the ball/racket model is chosen; OWLv2 finds the ball in only 2–10 of 52–78 frames, so ball contact mostly falls back to pose contact today); Task 13 (privacy policy rewrite, delete-my-data and prune for tracks, usage report, retiring on-device extraction).

**What this means for you.**
- Richard: once Travis merges, on-device extraction is on its way out (ADR 0022). `submit-extraction` still works for installed apps but refuses attempts the server is tracking.
- A new EAS development build is required for the app half (new native video export).
- Deploy order when cutting over: the hosted API needs `TRACKER_SUBMIT_URL`, `TRACKER_SUBMIT_TOKEN`, `TRACKER_CALLBACK_SECRET` and `API_PUBLIC_URL`, matching the Modal secret `skill-issue-tracker`.

## 2026-11-12 — Travis (Codex): resumed Task 12 app server-tracking flow

**What changed.** Continued the existing drafted tests into video preparation/upload, resumable attempt checkpoints, tracking polling, classification from duration, and still extraction at server timestamps. Native Swift helper probes display dimensions and exports large clips to 1080p. Classification, stills and replay use the exact prepared upload. Existing pending-still and clean-image flows remain integrated.

**Verified.** App 416 tests pass, pipeline 508 pass plus 2 todo, app TypeScript clean, check-state ok. Real AVFoundation landscape and rotated portrait export harness passes on macOS. Review found a missing-uploaded-file retry loop; regression reproduced it and the screen now clears that checkpoint and gives the retake/reselect instruction. No phone test, build, commit or deployment performed.

**Decisions.** Local polling allows a six-minute grace after the API timeout, with a twenty-minute overall cap, covering the tracker's fifteen-minute runtime limit. Successful exports stay in Documents for local replay. AVFoundation emits compiler deprecation/Sendable warnings under the Mac harness.

**What this means for you.** Task 12 local implementation and fix passed independent review. A new native development build is required for video preparation. Complete reference re-tracking, review the phase moves and rebuild bands before app cutover, then run the record/upload/tracking/stills/results path on Travis's phone. The Expo native bridge has not been verified in a complete iOS build. Read app/README.md for the updated flow and verification commands.


## 2026-11-11 — Travis (Codex): Modal connected; shared monthly budget policy

**What changed.** Modal CLI 1.6.3 installed in an isolated uv tool environment and
authenticated to `fusialabs`; token verification passed. Created the tracker secret
with its two shared keys (values kept private). Travis requires the
[shared Modal budget policy](docs/DEPLOYMENT.md#modal-budget--required-for-every-agent);
AGENTS.md and CLAUDE.md both link it. Travis confirmed “Saved the $30 total-usage cap” in the dashboard. Agent-side
dashboard inspection was unavailable; no GPU jobs or deployment had launched at confirmation.

**Task 10 resumed by Codex.** Added ball/racket contact with bounded swing search and exact pose fallback, object plumbing through pipeline/API, and tennis declarations. `npm test --workspace pipeline` → 505; API → 158; both typechecks pass; `npm run check-state --workspace scripts` → checkState: ok. Review found a finish-boundary collision; regression reproduced invalid-attempt behavior, now fixed by excluding finish. Real GPU fixtures and person-checked ±1-frame accuracy remain pending; rear-view validity is unchanged. All new changes uncommitted.

**User-video check, 2026-11-12.** User-video verification 2026-11-12: IMG_1039.MOV processed on A10 in 65.3 GPU seconds. 52/52 body frames, racket 49/52 and ball 2/52 at confidence >=0.5. Pipeline contact frame23 (766.667 ms) equals pose-only fallback; confident ball frames34/49 are outside impact, so ball/string contact accuracy remains unverified. Temporary cloud video and tracks deleted successfully; local results retained in plan scratch. No reference rows/bands changed.

**A10 live verification succeeded.** A10 deployed and live-verified on forehand-a8749840ad: 78/78 body frames, ball 10/78 and racket 74/78 at confidence >=0.5, tracker 1.0.0, 51.0 GPU seconds; parsed tracks and phase analysis succeeded (ready19, backswing40, contact47, finish51). Added libegl1/libgles2 required by MediaPipe, then recreated deployment to clear old containers. Temporary remote output deleted. Month metered usage $0.16069315, billed $0 at last read; $30 gross cap unchanged. Real contact accuracy and reference-band rebuilds remain pending.

**Earlier L4 retry deferred.** Retry after Travis redeployed: live call exceeded 180 s waiting for L4 capacity, never started. SDK cancellation requested; app stopped because call list still showed pending. Scratch cleanup succeeded. User deferred remaining tasks. Tracker needs redeployment for next live verification.

**Latest verification.** Verification 2026-11-11: pipeline 505, API 158, focused reference scripts 17 pass; exact check-state passes. Live L4 check never started (Modal capacity unavailable). Cancellation requested; unused tracker app stopped and confirmed tasks=0; scratch cleanup confirmed. Tracker needs redeployment for next live check. Metered Modal usage remained $0.01031854 at last read. No reference rows or bands changed.

**Task 11 tooling.** `track-references` uses unique temporary tracks for dry-run analysis and versioned durable tracks for apply. Reanalysis reads paired body/object tracks when available. Focused scripts tests 33 pass, relevant store tests 30 pass, scripts/store typechecks pass, pipeline 505 pass. Review fixed stale still seek times: reanalysis now updates phases and seek times atomically, including seek-only drift. Task 10 and 11 implementation reviews are clean; live acceptance remains pending. No live reference writes or band rebuilds performed. A late GPU job can recreate scratch after timeout; carry cleanup to Task 13.

**What this means for you.** Claude and Codex must check that policy before cloud
work. Server-tracking implementation lives in `.claude/worktrees/server-tracking`
at base `18e0763`, with Task 9 API changes under review; main still runs the prior
on-device system. Do not duplicate Tasks 1–8 or assume the tracker is deployed.


## 2026-11-11 — Travis (agent): whole-video coaching designed; tracking moves to a GPU server

**What changed.** Docs only, no code. A brainstorm with Travis produced:
- **Design (approved):** `docs/superpowers/specs/2026-11-11-whole-video-coaching-design.md`.
  Track everything relevant through the whole video (body, ball, racket), compare the whole clip
  against the reference including the lead-in, accept clips filmed from behind, and show up to
  three ranked fixes, each drawn on the athlete's own frame.
- **Decision (accepted):** `docs/decisions/0022-gpu-server-tracking.md`. The phone uploads the full
  video; a GPU server tracks it; references go through the same server; the video is deleted once
  tracked. **It supersedes ADR 0015 and ADR 0018, and ends ADR 0014's "the video never leaves the
  phone" follow-up.** Their status lines now link to 0022; nothing else in them was edited.
- **Mockup (Travis: "this looks good"):** `docs/design/fix-flow/index.html`, open it at phone width.
- **Plan 1 of 3:** `docs/superpowers/plans/2026-11-11-server-tracking.md` (server tracking).
  Plans 2 (whole-clip comparison) and 3 (drawn coaching) get written once plan 1 lands.

**Why.** Key frames are sometimes the wrong frames (tennis contact was 4-6 frames early), body
landmarks cannot see the ball or racket, and Travis found the coaching vague. Parked for the next
iteration on purpose: AI-generated drill videos, and grading coaching against a real coach; for now
a fault is still "outside the pro band".

**Verified.** Nothing to run: no code changed. Gates for the push: pipeline tests and check-state.

**What this means for you.**
- **Richard: ADR 0014 and 0015 were yours and were superseded without you in the room.** Travis
  decided it on 2026-11-11. Read ADR 0022's "Alternatives considered" and say so in an issue if you
  disagree; nothing is built yet, so this is the cheap moment.
- On-device extraction, `mac-reference-harness/` and `scripts/ingestReferencesIOS.ts` are slated
  for removal in plan 1's last task. Don't start new work on them.
- Plan 1 touches `api/`, `supabase-client/`, `pipeline/`, `scripts/` and `app/`. Agree with Travis
  who takes which task before either of you starts.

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
