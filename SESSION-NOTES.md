# Session notes

Newest first. One entry per work session. Written for each other, not for Claude.
Plain language. If you use a term, use the real name of the thing.

---

<!-- PREPEND NEW ENTRIES DIRECTLY BELOW THIS LINE -->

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

## 2026-09-15 — Richard (agent): closed the remaining Supabase bill leaks; coaching timeout fixed

**What changed:** Follow-up to yesterday's egress entry, below. Measured production first
(read-only SQL), then fixed:

- **Dead storage deleted (655 MB → 93 MB).** 289 PNG stills (384 MB) that `renderedFramePath`
  can no longer reach since the `.jpg` switch, 4 stills whose extraction row was gone, and 23
  attempt videos (178 MB) nothing reads - mostly devtools/review live runs. Reference clips and
  live `.jpg` stills untouched. Deleted through the Storage API, not by deleting rows.
- **`cron.job_run_details` never shrank.** The 10s coach wake-up logs 8,640 rows a day (6 MB in
  four days, ~550 MB a year against a 500 MB free database). Migration `20260915120000` schedules
  an hourly purge that keeps one day.
- **Attempt views stop signing videos.** Every `GET /v1/attempts/:id` poll signed the attempt's
  video (never uploaded since ADR 0015, so always a failing Storage call) and the reference video
  (the app never plays it). `videoUrl` is gone from `AttemptView` in `api/` and `app/`;
  `/v1/reference-clips` still signs its video.
- **One poll loop per attempt.** `session.tsx` and the root `CalloutRenderer` each polled the same
  attempt every 2s; `useAttemptPolling` now shares one loop between watchers.
- **Local `coach-worker` backs off while idle** (2s doubling to 16s): 306,589 empty queue reads
  in `pg_stat_statements`.
- **Hosted coaching was falling back to canned text.** Not a code regression: the same call
  measured 12.8-14.9s today through the production code path, but 44.7-44.8s in yesterday's slow
  window, against a 45s cap. `COACH_TIMEOUT_MS` is now 70s (`workers/src/evaluateJob.ts`), still
  inside the 90s job deadline.
- **Cleanup:** `getStorageObjectVersions` throws like every other store method (the
  pre-migration fallback is gone); media helpers only exported where used; `drillRationale`
  added to stale fixtures; `verifyRotationHandling.ts` typechecks and no longer leaks its temp
  dir on failure; root `.expo/` untracked and `.gradle/` ignored.

**What this means for you:** Deployed - reload the app, no EAS build. `AttemptView` no longer has
`videoUrl`/`reference.videoUrl`; nothing in the app read them. Rebased onto your `4028d3c`
(reference presentation): `loadReferenceMedia` keeps your `referencePresentation` mapping without
the video signing. Devtools live runs still upload their clip to `video-clips`, so that bucket
grows again with heavy devtools use. Still open: stills render at full video resolution at JPEG
q=0.9 (`OverlayRenderer.swift`); capping them needs an EAS build.

**Verified:** pipeline 326, app 200 (+6 shared-polling tests), api 59, workers 21 (+1 backoff
test), supabase-client 49, skill-registry 42, scripts 115; `tsc` clean in every package;
`check-state` ok. Purge migration's SQL run in PGlite first; its first production run (07:17 UTC)
succeeded with `DELETE 27504`, leaving 8,624 rows, oldest exactly one day old.
Deployed from a clean worktree of `7e17d79` after the Deno runtime check;
`hostedAcceptance.ts` → **16/16**, including `coaching came from the real provider: source
claude`. Production storage after deletion: `rendered-frames` 141 objects / 30 MB, `video-clips`
24 / 63 MB, zero PNGs.

## 2026-09-14 — Travis (agent): tennis reference phases and circle (#52)

**What changed:** Reproduced from latest tennis attempt (Sep 14, 8:39 AM) and
downloaded primary reference forehand-df27cf8357. Its first half-second contains
a different player; automatic contact 213 is follow-through. Visually reviewed
frames 20/50/179/219 show one stroke, including ball on strings at 179.

Added a display-only selection keyed to the exact extraction in
`skill-registry/src/referencePresentation.ts`. Rendering, API signing, and
landmark reads use that selection. Stills live under a separate `-review-v1`
render ID so old servers cannot mix corrected stills with old coordinates.
Both reference rendering entrypoints and the still verifier respect the review.
Reference rings now use their image's loaded aspect and disappear on image
failure or while a replacement image loads.

**What this means for you:** Four reviewed images uploaded; API deployed from
commit 4028d3c. Reload the app for the JavaScript ring fix. No native rebuild. Scoring, stored extraction analysis and reference bands
are untouched: this fixes the displayed example, not the automatic detector.
The existing compilation clip is unsuitable as an uncurated scoring reference;
replacing/curating the pooled source data remains follow-up work. When revising
this display review, increment its render version, render/inspect images first,
then deploy API. A new extraction ID requires a fresh review.

**Verified:** pipeline 328, app 194 (Swift compiler caches redirected to /tmp),
API 59, registry 42, scripts 115 excluding live row-level security (RLS) tests.
App/API type checks and Edge bundles pass. Scripts type check still has the
pre-existing drillRationale fixture and verifyRotationHandling errors.
`npm run check-state --workspace scripts` → ok. Images manually inspected. Authenticated hosted check passed 4/4:
landmarks exactly match the reviewed frame indices and downloaded storage images
are byte-identical to reviewed renders. Latest Sep 14 session opened at 390px in
local Expo web; reference elbow circle visually centered. The preview had a stale
localhost:8798 API address, redirected to the local verification API only inside
the test browser. Physical phone not tested.


## 2026-09-14 — Richard (agent): Supabase egress quota blown - measured the cause, fixed it, deployed

**What changed:** Supabase flagged "Egress Exceeded". The dashboard split was **~90% Storage**
(1.1 GB on Sep 10 alone), the rest PostgREST. Measured against production (read-only SQL:
`storage.objects` sizes, `pg_stat_statements`) rather than guessed:

- **Stills re-downloaded constantly.** A signed URL has a new token every signing, and
  expo-image caches by URL, so every 2s results-card poll and every history-screen load
  re-downloaded every still. Before Sep 13 those were PNGs of 0.8-1.8 MB (some basketball ones
  7.7 MB); a results card shows 8. `pg_stat_statements` shows ~3,300 Storage object reads, which
  at ~1 MB each matches the dashboard total. **Fix:** new `public.storage_object_versions` RPC
  (migration `20260914120000`); `api/src/media.ts` appends `#v=<last write>` to each still URL,
  and `app/lib/stillSource.ts` turns that into an expo-image `cacheKey` (path + version), so each
  still downloads once per version. The version still changes when pass 2 overwrites a still
  with the flaw callout. The fragment never reaches Storage; with no version the app behaves as
  before.
- **Full landmark rows (0.9-3 MB each) fetched ~4,000 times.** `evaluateJob` read the whole row
  for `features`; `submit_extraction_and_enqueue` and `createPoseExtraction` returned the whole
  row, echoing the landmarks just uploaded; `reference-frames` re-read the full array on every
  cold edge isolate; `ingestReferencesIOS`' dedup check and devtools/review's listings read full
  rows for existence/summary fields. All now use summary columns. `reference-frames` slices only
  the key frames server-side (`getImageLandmarksAtFrames`, a PostgREST JSON path): **11 KB
  instead of 721 KB**, measured on basketball's reference.
- **Dev tooling re-downloaded every reference clip's landmarks per run** (reanalyze, verify,
  band rebuilds, render-frames, devtools/review). Landmarks never change, so
  `SupabaseStore` now takes an optional `landmarksCache`; `scripts/landmarksCache.ts` stores them
  on disk in `scripts/.cache/` (gitignored), one download per extraction per machine.
  `getLatestPoseExtractionsForSkill` also stopped downloading superseded extractions' landmarks.

**What this means for you:** Deployed: migration applied, `api` and `coach-worker` redeployed
from a clean worktree of `1a766e0`; reload the app to pick up the cache keys (pure JS, no EAS
build). **Hosted coaching is falling back to canned text**, unrelated to this change: the
Claude call measured 44.7s/44.8s locally against the worker's 45s timeout, and Sep 12's coach
code timed out at 45.0s too - see STATE.md's Blocked section. `SupabaseStore.createPoseExtraction` and
`submitExtractionAndEnqueue` now return `PoseExtractionSummary` (no `landmarks`) - tsc catches
any caller that used them. **Deploy only from committed code**: at the time of writing another
session had uncommitted `pipeline/` work in this checkout, and a function deploy bundles the
working tree. Not done here: ~400 MB of orphaned `.png` stills sit in `rendered-frames` (storage
size, not egress - cleanup is destructive, so it needs a human yes); stills render at full
video resolution at JPEG q=0.9 (`OverlayRenderer.swift`), and capping them would cut the
first download further but needs an EAS build; `session.tsx` and `CalloutRenderer` poll the same
attempt in parallel.

**Verified:** app 193, api 56 (+1 failure in the skills-content test from the other session's
uncommitted golf `validity` change, untouched here), workers 20, supabase-client 49, scripts 114
(excl. `rlsIsolation`), `check-state` ok, tsc clean for supabase-client/api/workers/scripts/
devtools/review/app apart from pre-existing `drillRationale` test-fixture errors. The migration
and its privilege assertions (added to `verifyHostingDatabase.mjs`) ran in PGlite, because this
Mac's Homebrew `postgresql@15` is broken (missing ICU 74) - not yet run under that harness.
`pipeline` shows 5 failures from the other session's in-progress `pipeline/` edits; nothing here
touches `pipeline/`; the same commit in a clean worktree passed pipeline 295, api 57, workers 20,
supabase-client 49, app 193, plus the Deno bundle check. Deployed, then
`HOSTED_API_URL=... node --import tsx scripts/hostedAcceptance.ts` → **15/16**: submit and
repeat submit (the projected RPC) pass; two new checks pass - still versions identical across two
re-signings, reference-frames 5,415 bytes. Fails only `coaching came from the real provider`
(timeout above). **Not verified:** on a device, and the egress drop itself - check the dashboard
over the next few days.

## 2026-09-14 — Richard (agent): fixed `npx expo start` failing with "Unable to resolve ../../App"

**What changed:** Richard hit this the moment he tried to `npx expo start` and open the app:

```
Unable to resolve "../../App" from "node_modules/expo/AppEntry.js"
```

Root cause: `app.json` and `eas.json` at the **repo root** - not `app/`, the real project - which
turned out to have been sitting there, committed, since `f7f4229` on 2026-08-30 (Travis's own
"update" commit, presumably `eas`/`expo` run from the wrong directory that day, the exact same
mistake an earlier session already hit once and cleaned up locally without ever checking whether
a copy had already been committed). Root's own `package.json` has no `main` override, so once
Expo CLI sees a root `app.json` and treats root as a project, it falls back to the stock
non-router `AppEntry.js`, which hardcodes an import of a root-level `App.js` - which has never
existed here, since this project is 100% Expo Router. Deleted both stray files via `git rm`;
`app/app.config.js` and `app/eas.json` (the real config, same EAS projectId) are untouched.
Confirmed no stale Metro/watchman process or cache was also in play - nothing was running, and
no `metro-cache`/`haste-map-*` existed in `$TMPDIR` - this was purely the stray root config.

**What this means for you:** if `expo start` or `eas build` ever look like they're running against
the wrong project again, check `pwd` first - **always run them from `app/`, never the repo root**.
There is no root-level `npm run start`-style passthrough today; `cd app` is required. If a stray
root `app.json`/`eas.json` reappears, it's this same mistake happening a third time, not a new bug.

Gates run before this push: `npm test --workspace pipeline` (295), `npm run check-state
--workspace scripts`.

## 2026-09-14 — Richard (agent): a live attempt filmed sideways or upside down is now caught before scoring; re-investigated #41, didn't force a fix

**What changed:** Richard asked to keep pushing on robustness toward a bar
where users won't hit algo bugs. Rather than keep tuning phase detection
(diminishing returns there this week - see the audit two entries back),
looked for a different class of risk: garbage input that the pipeline
currently accepts and scores as if it were normal.

**Shipped: `checkAttemptValidity` (`pipeline/src/validity.ts`) now rejects a
clip that's sideways or upside down, before any metric is computed.** Two
new generic sub-checks, both running for every skill (not basketball-only,
unlike the existing wrist-travel check):

- **Sideways**: the tracked body's own bounding box (shoulders/hips/ankles/
  wrists) is wider than tall by more than `MIN_BODY_ASPECT_RATIO` (0.65).
  Not a metadata check - `FrameRotator` in `app/modules/pose-extractor`
  already fixes a clip whose rotation is carried as display-matrix metadata.
  This catches the OTHER case: rotation baked into the pixels with no
  metadata to read at all, which is a confirmed real failure
  (`real-clip-free-throw-woman-left`, already in `pipeline/test/fixtures/` -
  `ffprobe` reports no rotation tag on it whatsoever). Checked this is a
  real path a live attempt can take, not just a curation-pipeline concern:
  `app/app/index.tsx` uses `ImagePicker`, so a user can pick a video from
  their library, not just record live - exactly where a video re-encoded by
  some other app could pick up this defect.
- **Upside down**: shoulders below hips below ankles on a majority of
  frames. A 180-degree rotation has the SAME bounding-box aspect ratio as
  upright, so the sideways check alone can't see it - this is a separate,
  logical (not tuned) invariant: a real standing/moving human's shoulders
  are never below their hips. Majority vote, not any-frame, because a real
  clip's head can momentarily distort a naive per-frame reading (measured:
  1/150 frames on a real golf clip, from a head tilt during the swing, not
  bad footage).

Both thresholds are backed by real data, not guessed: checked against every
real clip already discovered this week - the 9 basketball fixtures, the 12
golf `IMG_97xx` clips, and 7 tennis clips from the multi-skill audit two
entries back - 28 legitimate clips across all three shipped skills, all
comfortably clear of both thresholds, plus the one confirmed-real rotated
clip, comfortably on the other side. `npm test --workspace pipeline` → 295
passed (was 291) - one real-clip regression test (this rejects the known
rotated fixture now, where it used to silently score it - `stanceWidthRatio`
1.68 and `kneeBend` 108.8, both outlying every other real clip) plus five
synthetic ones pinning the exact mechanics. Every other workspace (api,
workers, coach, app, skill-registry, reference-bands, supabase-client) still
green - this only touches `pipeline/`.

**Investigated `#41` further, did NOT ship a fix.** Re-checked the pinned
fixture (`real-clip-free-throw-right2`): the structural `setup === dip`
collapse this issue originally reported is already gone, as a side effect
of unrelated tuning that landed since. The underlying wrong answer is not -
rendered the real video at the current `dip`/`setup` frames and they're
still mid-dribble, not the loaded shot pocket, which sits at a real,
unambiguous knee-angle minimum the current search never reaches. Checked
the obvious fix (bound how far back the search may look, the same style of
fix that worked for golf's `address` this week) against all 9 basketball
fixtures and it does NOT generalize: the clip this issue is about needs a
tighter bound than `right3`'s own, already-verified-correct answer can
survive - distance-from-anchor discriminates nothing here, unlike golf.
Wrote up the full evidence on the issue rather than guess under time
pressure at a fix for a metric (`kneeBend`, `elbowAngle`) real coaching
depends on.

**What this means for you:** a real user picking a badly-encoded video from
their library, or somehow recording sideways, now gets an actionable
message instead of confidently wrong coaching - this closes a real gap, not
a hypothetical one. Basketball's `dip`/`setup` accuracy on a real dribble-
into-shot motion (both the already-documented cases and `#41`'s) is
unchanged - still open, now better understood. Nothing else in this
session's list moved: golf's `impact`/`finish`, left-handed golf (`#50`),
tennis-backhand-one-handed's `ready` phase (`#51`), and basketball's 2-clip
band (`#45`) are all exactly where the last two entries left them.

---

## 2026-09-14 — Richard (agent): multi-skill visual quality audit finds and fixes a second golf address bug, confirms basketball's known dip/setup gap, finds a new (low-severity) tennis one

**What changed:** Richard asked for a broader pass than golf alone: sample real
clips across ALL FOUR shipped skills, run them through the actual pipeline,
render the skeleton overlay at every resolved phase PLUS several evenly-spaced
frames across the rest of each clip (to catch a marker or laterality bug even
on a frame no phase lands on), and look at every one against the real video -
specifically hunting for "runs with no error but is still wrong," not just
crashes. Picked 14 clips (mostly an actual RNG draw, 3 per skill, plus 2 added
by hand for coverage a draw happened to skip) from the pool of real clips this
repo already has cached landmarks for - golf's 12 IMG_97xx phones clips,
tennis-forehand and tennis-backhand-one-handed's reference-archive clips plus
one back-view reference-inbox clip each, and 4 of basketball's downloaded
free-throws (including the one basketball clip actually in the official
band). Contact sheets + a summary of every clip's raw phase/laterality
numbers are in `scripts/quality-audit/` (gitignored - see its `README.md`
for the full writeup this note summarizes).

**Found and FIXED:** golf's `address` fallback (added just yesterday via
`minLengthFrames`/`lagFrames`) had a second failure mode - on 3 of the 12
real clips (IMG_9735, IMG_9729, IMG_9733), the true early address plateau
got fragmented by smoothing into runs individually too short to satisfy
`minLengthFrames`, while the clip's OWN chaotic follow-through happened to
smooth into a coincidentally longer flat-looking run much later - the
"pick the longest run anywhere" fallback picked that instead, reporting
`address` 62-97% through the clip (mid-swing, not the real stance). Fixed
with a new `maxFallbackFraction` param (`pipeline/src/strategies.ts`,
declared as `0.4` on golf's `address`) that makes the fallback blind to any
run starting past that fraction of the clip - justified by golf's own
filming instructions, which already require the clip to open on a still
address. Swept against all 12 real clips plus both golden fixtures; verified
against actual video frames, not just numbers. `npm test --workspace
pipeline` → 291 passed (was 289; 2 new synthetic tests pin the exact failure
shape). Zero regression on the golden fixtures - they satisfy
`minLengthFrames` directly and never reach this fallback at all.

**Found, NOT fixed, filed as `#51`:** `tennis-backhand-one-handed`'s `ready`
phase (`initial_plateau` on `wristHeight`, no `minLengthFrames` declared -
unlike golf, so the first plateau found is accepted no matter how short)
can collapse onto a mid-stride walking frame instead of a real stance -
confirmed unambiguously on `federer-a.mp4` (a real, currently-ingested
reference clip: frame 7 shows Federer walking, racket down, while the real
backswing top is visibly frame 37). Lower severity than it sounds: this
skill's only metric reads `contact`, not `ready` or `backswingTop`, so
today's scoring is unaffected - only the "ready" key-frame shown to a
user/coach would be visually wrong. Not fixed here because this skill has
only 3-4 real clips to tune and verify a fix against, well short of golf's
12-clip bar - a rushed port of golf's exact params would be exactly the kind
of unverified tuning this repo's process exists to prevent.

**Confirmed, not new:** basketball's `dip`/`setup` collapsing onto a
mid-dribble frame (2 of the 4 basketball clips sampled) is already
root-caused and pinned in `pipeline/test/realClipCoverage.test.ts` and
`docs/PIPELINE.md` §6.4 as real motion variance (a pre-shot dribble can
genuinely bring the wrist lower than the actual shot's gather does) with an
explicit "do not tune the heuristic" directive - this audit corroborates
that existing finding rather than surfacing something new, so it wasn't
touched.

**Also found, both are data-curation gaps in `reference-inbox/` (unreviewed
by convention, never touched):** `tennis-forehand/drill-backview.mp4` is a
ball-machine drill with dozens of reps, not one swing - `contact` landed on
frame 722, a much later repetition, the same class of problem as the
earlier-found `federer-courtlevel` multi-shot rally. `tennis-backhand-one-
handed/federer-backview.mp4` looks trimmed to start already at/after
contact - the whole "ready" through "contact" arc the overlays show is
really all follow-through. Neither should be promoted to `reference-archive/`
without re-trimming first.

**What looked clean:** pose tracking itself (joint placement, side
selection, skeleton connectivity) was visually correct on every one of the
14 clips, including every back-view clip - no drifted marker, no limb-swap,
no backwards side pick anywhere in this sample.

**What this means for you:** golf's `address` is now more robust than
yesterday's note claimed - if you were about to build on "golf address/top
are fixed," that was true for 9 of 12 clips, now closer to 11 of 12 (IMG_9724
still has no real address in frame at all, a data clip, not a fix). Basketball
and tennis-forehand/backhand-one-handed did NOT get code changes this
session - `#51` is real but low-priority and unclaimed. `scripts/quality-
audit/` and `scripts/golf-review/` are both local-only (gitignored) - ask if
you want the images directly rather than regenerating them.

---

## 2026-09-13 — Richard (agent): golf's address/top phase detection fixed against 12 real organic clips; impact/finish and left-handed support still open

**What changed:** Travis dropped 12 real iPhone golf-swing recordings (both
right- and left-handed golfers) into `scripts/harvest-inbox/golf/`. Ran them
through the actual `golf-iron-swing` pipeline, rendered the skeleton overlay
on the detected phase frames, looked at every one, and fixed what the images
showed was wrong.

`address` broke on two real patterns a curated fixture never had: a brief
practice waggle before the real stance, and a long natural sway that drifted
past a fixed-reference tolerance no matter how it was tuned. Fixed with two
new, general (not golf-specific) params on `initial_plateau`
(`pipeline/src/strategies.ts`): `minLengthFrames` (require a candidate still
run to last a minimum length, falling back to the longest run found, never
the clip's last frame) and `lagFrames` (compare each frame to a recent point
instead of a fixed anchor, so slow genuine drift doesn't fail a check that a
fixed reference can't survive). `top` sometimes found the follow-through
instead of the real backswing peak (a tall finish can out-reach a compact
top) — fixed with a new `maxFrameFraction` on `global_extremum_after`,
bounding the search to a fraction of the clip's own remaining length. A
real-seconds version of that same bound was tried first and rejected — it
broke golf's own slow-motion golden fixture, because the same real motion
spans far more frames on a slow-mo capture.

**What's still broken:** `impact` and `finish` still collapse onto `top` on
most of these 12 clips. The downswing is a handful of frames where the
backswing is dozens — no single smoothing window handled both, and every
narrower-window or lagged-tolerance variant that fixed some of these clips
regressed one of the two curated golden fixtures (`real-clip-golf-dtl-rory`,
`real-clip-golf-dtl-slowmo`). Reverted `impact`/`finish` to their prior,
still-safe config rather than ship a regression — this is real, unsolved
work, not swept under anything. Separately: `IMG_9732` "succeeds"
structurally (four distinct phases) but `top` is a peace-sign pose, not a
backswing — the clip doesn't contain a clean single swing, a data problem
no signal tuning fixes. And left-handed stance support was not started:
`earlyExtension`/`headSway` are raw image-x displacement with no facing
resolution, so they'll read backwards for the left-handed clips in this same
batch regardless of phase-detection quality — filed as `#50`, since real
data for both stances now exists to build and verify it against.

**Verification:** `npm test --workspace pipeline` → 289 passed (was 283; 6
new tests cover `minLengthFrames`, `lagFrames`, and `maxFrameFraction`
directly, including the off-by-one-prone "falls back to the longest run, not
the last frame" case). Both golden real-clip fixtures still pass unchanged.
Visual proof is in `scripts/golf-review/` (gitignored, not pushed) — every
clip's four phase frames as rendered PNGs plus a `README.md` explaining what
to look at, most usefully `IMG_9725.address-f35.png` /
`IMG_9725.top-f59.png` (both genuinely correct) next to `IMG_9732.top-f87.png`
(the pose, not a backswing).

**What this means for you:** `address`/`top` are real improvements, safe to
build on. Don't trust `impact`/`finish` timing on organic footage yet — the
metrics that read off those phases (`spineTiltAtImpact`, `earlyExtension`,
`headSway`) inherit whatever frame got picked, right or not. Don't trust any
metric on a left-handed clip at all until `#50` lands. `scripts/golf-review/`
is local-only (gitignored) — ask if you want the PNGs directly rather than
regenerating them.

---

## 2026-09-13 — Richard (agent): back-view robustness verified for single-arm skills; found a real two-handed-grip laterality gap

**What changed:** No code changes - this was a stress-testing/investigation pass, per Richard's
explicit ask to keep iterating against real footage "until ALL these test videos can reliably go
through the pipeline." Harvested ~10 new tennis videos (forehand/backhand/one-handed-backhand,
`npm run harvest-youtube`), screened all ~39 files now in `scripts/harvest-inbox/tennis-*` by
contact sheet, deleted 5 large ones with no usable content (two-person coaching demos, wide
broadcast shots with the subject too small), and cut 8 short clips into `reference-inbox/`,
prioritizing genuine BACK-VIEW footage (a real gap - most of what we'd curated before this was
front/side).

**The actual question:** does the pipeline (canonicalization, laterality resolution, skeleton
rendering) work correctly when a real user's camera is behind them, not to the side or in front?
Extracted 6 of the new back/front-view clips via the real iOS pipeline and checked.

**Answer for the skills we actually ship: yes.** A real back-view one-handed-backhand clip
(Federer, confirmed right-handed) resolved `side=right` with a strong 39% margin, and the
rendered skeleton overlay draws correctly on his visible right arm - no mirroring bug, no
left/right swap. Checked three back-view clips' overlays total; all correct. Canonicalization
already handles this (yaw-based rotation into a body-canonical frame doesn't care which way the
body is facing), and laterality's `dominant_limb`/`excursion` model works the same as it does on
front/side footage for a single-arm stroke.

**Found a real, different gap: `dominant_limb`/`excursion` picks the wrong arm on a two-handed
grip, confidently.** Alexander Zverev (right-handed, confirmed by an in-video title card) hitting
a two-handed backhand, back view, resolved `side=left` at a 64.2% margin - not a thin, correctly-
uncertain call, confidently wrong. Rendered the overlay to rule out a tracking bug: it draws
correctly on his actual left hand, which really is gripping the racket (both hands share one
grip) - the *tracking* is right, the *choice* of which hand counts as "dominant" is wrong. Root
cause: `excursionSignal` measures which wrist sweeps a bigger 3D bounding box, which correctly
identifies the hitting arm on a one-handed stroke but not on a two-handed one, where the top
(non-dominant) hand sits further from the rotation axis and can physically travel further than
the bottom (dominant) hand. A second two-handed clip (Djokovic, right-handed) showed the same
direction of error at lower confidence (8.6%). Filed **#49** with the full evidence and a couple
of untested directions (declare dominant side instead of inferring it; measure at the elbow
instead of the wrist).

**Not a live bug** - `tennis-forehand` and `tennis-backhand-one-handed` are both single-arm, and
both are proven correct including from back view. This matters for whenever a two-handed-backhand
skill gets built, which is not scoped yet - `reference-inbox/tennis-backhand/` now has 4 real
two-handed clips (2 back-view, 2 front-view) sitting ready for whoever picks that up, but there is
no `content/skills/tennis-backhand.json` yet and building one is real, separate work (the full
`adding-a-movement` process), not something to improvise off the back of this finding.

**What this means for you:** `scripts/harvest-inbox/tennis-forehand,tennis-backhand,tennis-
backhand-onehand` went from ~1.7GB to freed space via deletions + in-place trims (a few
`ffmpeg setpts` speed corrections on slow-motion source clips, so their timestamps reflect real
elapsed time - matters for anything that reads `dtSeconds`, like `wristSpeed`). Remaining
harvest-inbox files are mostly still UNREVIEWED multi-clip compilations (ATP forehand/backhand
compilations, ~20-35 min each) - good source quality (court-level, clean per-segment) but need
the same manual segment-picking treatment as the ones already pulled, not yet done for lack of
time, not because they're bad.

**Verified:** `npm test --workspace pipeline` → 283 passed (unchanged, no pipeline code touched).
Real iOS extraction on 6 clips, 3 overlay renders visually inspected against known player
handedness.

## 2026-09-13 — Richard (agent): suggested-drills section shipped; coaching voice refined

**TL;DR:** Richard asked for a "suggested drills" section and for the coaching feedback to sound
less AI-generated, "like a coach standing right next to you." The surprising part going in: the
DATA side of drills already existed and was already solid - Claude (and the deterministic
fallback) already picked 2-3 catalog drills targeting the biggest out-of-band flaws, schema-
enum-validated so it can't invent one, and the app already rendered `DrillCard`s for them. The
actual gaps were (1) no section identity - just floating cards with a "Practice drill N" label
and no heading - and (2) the coaching *voice* itself, which was already well-grounded but read
like a report, not a person.

**What changed:**

1. **New `CoachOutput.drillRationale` field** (`coach/src/{types,schema,prompt,index,fallback,
   stubClient}.ts`) - 1-2 sentences tying the picked drills to *this* attempt's actual flaws,
   grounded exactly like everything else the model says (schema-required alongside `drillNames`,
   forced to `null` when zero drills are picked, whatever the model wrote - same pattern as a
   clean phase forcing `whyItMatters`/`correction` to null). The deterministic fallback path gets
   one too, naming the real flagged metrics rather than a generic line. `app/lib/api.ts`'s mirror
   type has it as `string | null | undefined` - **absent, not just null, on every coach_output row
   written before today**, and the UI must treat both identically (it does - a plain truthiness
   check, no crash on old rows).
2. **A real section now, not floating cards**: `AttemptComparisonCard.tsx` renders a "Suggested
   drills" heading + the rationale (when present) above the drill cards. Dropped the redundant
   per-card "Practice drill N" label from `DrillCard.tsx` (removed the `order` prop entirely) -
   the section heading already says what this is, repeating it on every card was clutter.
3. **System prompt got an explicit Voice section** (`coach/src/prompt.ts`) - the grounding rules
   were already excellent (verbatim-numbers-only, no visual claims, gentle on single-clip bands)
   and are untouched. Added: say the important thing first and plainly, no hedging on what the
   numbers already show, corrections as a physical feeling not a geometry lesson ("punch the
   elbow through" beats "increase extension by 13°" - the number's already in the metric row
   right there), match length to actual severity instead of uniform padding, earn compliments
   with a specific rather than handing out generic praise, and a banned-phrase list ("it's
   important to note", "overall,", "additionally,", any sentence you could cut and lose nothing).

**What this means for you:** the actual Claude-generated text quality can only really be judged
against a live model call - everything here is prompt instructions and schema, verified for
plumbing (grounding, null-forcing, backward compat) via 10 new tests across `coach/test/`, not
for "does this actually read better," which needs a real attempt. Worth watching the next few
real coaching calls to see if the voice change lands the way it's meant to, and tightening the
prompt further if it doesn't. Did not touch the static drill-catalog `why`/`how` text in
`content/skills/*.json` - that wasn't what Richard flagged as sounding generated, and it's
already fairly specific per-drill copy, not templated.

Gates run before this push: `npm test --workspace pipeline` (283), `coach` (68), `app` (188),
`api` (55), `workers` (20), `supabase-client` (45), `npm run check-state --workspace scripts`.

## 2026-09-13 — Travis (agent): TestFlight build config documented; no second privacy policy

**What changed:** `app/README.md`'s "Ship to TestFlight" section now points to Richard's
`docs/PRIVACY.md` for the Privacy Policy URL that external TestFlight testing needs. A separate
policy draft (`docs/privacy-policy.md`) was written in parallel before pulling, then deleted
unpublished once `8a3f2b2` turned out to already cover it, so there is one policy, not two.

An in-app "Delete my data" button was also started, then stashed on Travis's machine unfinished
(`git stash list`: "WIP delete-my-data button"). It predates `8a3f2b2` and duplicates its
`POST /v1/me/delete-data` route, so it should not be popped as-is. If the button is picked up
again, build it on Richard's route instead.

**Verified:** `npm test --workspace pipeline` 283 passed; `check-state` ok. Docs only.

**What this means for you:** Nothing in code. One open point on your `docs/PRIVACY.md`: its
email path says a support human deletes data "using the requester's own session", but an
anonymous user has no way to give anyone that session, so an email request cannot be carried
out today. The in-app button is the real fix.

## 2026-09-12 — Richard (agent): tennis-backhand-one-handed has a real reference band; both tennis skills' camera-angle metadata was backwards

**What changed:** Continues directly from the entry below - a concurrent window had already
landed `wristSpeed` (the measurement primitive) and left "author the skill JSON" as Phase 4.
Finished that, plus two more things the real data surfaced.

**1. `content/skills/tennis-backhand-one-handed.json`'s `contact` phase now uses `wristSpeed`**
instead of `armExtension`, same `global_extremum_after` strategy. Filled in the file's
`whyItMatters`/`instructions` placeholders. Also fixed a real bug in `global_extremum_after`
itself while stress-testing this against `federer-courtlevel`'s real landmarks: it searched
the RAW signal with no smoothing, unlike every walk-based strategy in the same file. Fine for
`armExtension` (a spatial distance, already smooth) but wrong for a differenced velocity
signal - a single-frame landmark-jitter spike in raw `wristSpeed` exceeded the genuine swing
peak on that clip. Now smooths first (`pipeline/src/strategies.ts`); basketball/forehand are
unaffected (smoothing an already-smooth signal doesn't move its argmax).

**Honest limit, not swept under anything:** contact detection on real broadcast tennis is
still not frame-perfect. Verified against the actual ball position in the source video for
`federer-a` (ball at the wrist ~frame 30, gone by frame 35) - the shipped detector lands at
frame 48, later than that. It is a large, verified improvement over the old signal (which
landed AT/before `backswingTop`, i.e. still in the ready stance, on 2 of the 3 clips) - not a
precise one. Tried several alternatives against all 4 real clips before accepting this:
`elbowAngle`'s local minimum (looked clean on one clip, wrong on another - it's the top-of-
backswing coil position, not contact, on some swings), `nearest_local_extremum_forward`
instead of the global search (stops on early noise every time, even smoothed up to a 29-frame
window). Further precision needs either ball-tracking or much more consistent reference
footage (single camera style/pace) - more algorithm tuning against increasingly-diverse
broadcast clips is a losing trade at this point. Real-clip regression tests in
`pipeline/test/tennisBackhandSkill.test.ts`, fixtures committed.

**`federer-courtlevel.mp4` moved to `reference-inbox/tennis-backhand-one-handed/needs-retrim/`**,
not ingested. 13.5s and a full wrap-finish pose appears ~7s in - this is very likely a
multi-shot rally clip, not one groundstroke, and phase detection cannot be expected to work on
it regardless of signal choice (every skill's pipeline assumes one repetition per clip). See
the README left in that folder.

**2. Both tennis skills' `referenceView` was backwards, same mechanism as basketball's fix
earlier this session.** Checked live `canonical_yaw_degrees` on every contributing clip:
forehand is 4 coronal + 1 sagittal, backhand is 3/3 coronal - both declared `"sagittal"`.
Broadcast tennis is filmed from behind the baseline, which is a coronal view (front/back
plane), not side-on - every reference clip for both skills came from harvested broadcast
footage. Fixed the declaration on both. This one needed more than a label fix: both skills'
own `instructions[]` told a real user to film "side-on," the opposite of what the reference
data actually is - rewrote both to say "film from behind or in front of the player, along the
court's length" instead. Filed **#48** with the full evidence. Re-ran `rebuild-band` on both
skills (no re-extraction needed, `npm run rebuild-band <skill>` re-derives from what's already
in the database) - forehand's `mixedViewWarning` still fires (genuine 2-coronal/1-sagittal
mix among its 3 confident-laterality clips) but no longer claims the declaration disagrees;
backhand's is silent (its 3 clips agree).

**What this means for you:** both tennis bands are real now (3 clips each, `confidence=low`
by construction below ADR 0011's floor of 5 - same documented gap basketball has). If you're
adding more backhand clips, keep filming them the way the current 3 were shot (broadcast-
style, from behind/in front) or the band pools two camera angles for real, not just as a
mislabel. `docs/PIPELINE.md` and `.claude/skills/adding-a-movement`'s Phase 0 doc (both the
`.claude/` and `.agents/` copies) are updated: speed IS expressible now (`prevWorld`/
`dtSeconds` on `MeasurementArgs`), with the caveat that a differenced signal needs real-clip
verification a position signal doesn't, not something to reach for reflexively.

**Verified:** `npm test --workspace pipeline` → 283 passed. `npm test --workspace
skill-registry` → 39 passed. `npm run check-state --workspace scripts` → ok. Real production
ingestion run for both skills (`ingest-references-ios` / `rebuild-band`), real
`reference_bands` rows, not a local script's approximation.

## 2026-09-12 — Richard (agent): uploads no longer need the screen held open; retry-with-backoff on every network call; wristSpeed vocabulary for backhand

**What changed:** Fixed the "Unable to resolve module ../../App" crash (documented in
`app/README.md`) - it only reproduces when the dev server is started from the repo root
instead of `app/`, a workspace-hoisting footgun, not a code bug.

The real ask: why must the screen stay open during upload? Answer was "it doesn't have to,
nothing actually depends on foreground" - so `app/lib/api.ts` and `app/lib/upload.ts` now
retry a timeout/5xx/network failure twice (500ms, 1500ms backoff) before giving up, sharing
one `withRetry` policy via a duck-typed `.retryable` tag (a 4xx never retries - it'll fail the
same way again). `app/app/index.tsx` checkpoints each expensive step (on-device pose
extraction, attempt creation, still uploads) in a ref keyed by video URI, so a retry resumes
instead of re-running analysis from scratch. The Sessions button and skill picker are now
reachable mid-upload instead of hidden, and copy no longer tells the user to keep the screen
open. **What this does NOT do:** true OS-level backgrounding (home button, app switch) - that
still needs `UIBackgroundModes`, native changes, and an EAS rebuild on a real device, none of
which happened here. This is "don't block the UI thread and survive a network blip," not
Snapchat's actual background upload.

Also fixed a real bug the auth test surfaced: `getSessionManager`'s `create`/`refresh` were
independently wrapped in `withRetry` *and* called from inside `requestOnce`, which is itself
retried by the outer `request()` - a stalled auth backend was retrying up to 3×3=9 times, not
3, and the fix (drop the inner wrap, rely on the outer one) is in `app/lib/api.ts`.

Separately, left over from tennis-backhand work: `pipeline/src/angles.ts` gained `wristSpeed`
(world-space wrist velocity, needs the previous DETECTED frame + true elapsed time, not a
fixed 1/fps) and `pipeline/src/features.ts`'s `extractFeatureSeries` now threads that through
sequentially instead of `.map`. Added because `armExtension`'s single global max - which
works for forehand contact - lands on the backhand's *held finish* instead (measured on
federer-a/b/courtlevel, wawrinka), and wrist speed doesn't have that failure mode. **Not yet
wired into `content/skills/tennis-backhand-one-handed.json`** - the primitive exists, the
skill doesn't declare it yet. `pipeline/src/metrics.ts`'s `bestVisibleFrameNear` recovery now
also runs when the phase frame itself has zero detection, not just poor visibility - it was
silently skipping that recovery before, for no reason tied to what the function actually does.

**What this means for you:** Nothing here needs a new EAS build - all pure JS, live on next
reload. If you pick up tennis-backhand: the vocabulary work for a speed-based contact
detector is done and tested, only Phase 4 (author the skill JSON with `wristSpeed` as a frame
signal, sweep phase-detection strategies against it) is left.

**Verified:** `npm test --workspace app` → 187 passed (26 files). `npm test --workspace
pipeline` → 271 passed. `npm run check-state --workspace scripts` → ok. `tsc --noEmit -p
app/tsconfig.json` → clean. **Not verified:** on a real device or simulator - this is unit-test
and typecheck only, same standing gap as most of `app/`.

---

## 2026-09-12 — Richard (agent): privacy policy + real delete-my-data, against a TestFlight-review gap list

**What changed:** Pulled Travis's latest two commits first (`5061178`, `f00e68b` - progress-bar
and reference-stills work below) - clean fast-forward, no conflicts. Then went through a friend's
pre-review gap list (7 items) and decided what to actually build versus document versus flag as
needing a human, rather than either fixing everything blindly or writing the whole list off.

**Built, tested, real:**

- **`docs/PRIVACY.md`** + a published policy (link in that file) - verified every factual claim
  against the actual code first (video never uploaded - ADR 0015; only measurements reach Claude -
  `coach/src/prompt.ts`'s own system prompt; anonymous accounts can't be recovered - true, no
  sign-in exists yet) rather than restating the reviewer's claims on faith.
- **A real delete-my-data path**, not just a promise in the policy: `SupabaseStore.
  deleteAllDataForUser()` (`supabase-client/src/SupabaseStore.ts`) deletes every `video_clips` row
  the caller's verified anonymous session owns (cascading to `pose_extractions`/
  `attempt_evaluations` via the existing FK) plus their `rendered-frames` stills, and
  `POST /v1/me/delete-data` (`api/src/routes/account.ts`) exposes it. This was buildable for real,
  not just a documentation fix - despite `docs/ARCHITECTURE.md` still saying "no auth system
  exists", real anonymous Supabase Auth + per-account quota (`consume_api_quota`, 20 attempts/60
  submissions per hour) already shipped since that doc was written, and `video_clips.user_id` IS
  populated for every hosted attempt. Worth a fresh look next time a doc says something is
  unbuilt - check the code, not just the doc.
- `scripts/hostedAcceptance.ts` now ends its run by calling the new route for both its throwaway
  accounts and asserting the owner's attempt is actually gone afterward (`GET /v1/attempts/:id`
  denies, not just omits it from history) - the strongest available proof it deletes for real.
  **Run against the live project, with your go-ahead:** redeployed `api`/`coach-worker`
  (`npm run build-edge --workspace scripts`, the Deno network-double check, then
  `supabase functions deploy api coach-worker --project-ref oshmuikxslystkvdomff --use-api` -
  no migration needed, this change touched no schema), then the acceptance script itself →
  **14/14**, including a real attempt created, deleted, and confirmed gone (`clipsDeleted: 1`,
  then `GET /v1/attempts/:id` → 404). The original 11 checks still pass unchanged, so this
  redeploy did not regress anything the last one proved.
- Tests: `supabase-client` +7 (`test/deleteAllData.test.ts`), `api` +3 (`test/account.test.ts`).
  `npm test --workspace pipeline` (270), `--workspace scripts` (110, excl. `rlsIsolation`),
  `--workspace api` (55), `--workspace supabase-client` (45), `--workspace coach` (58),
  `--workspace skill-registry` (39), `--workspace workers` (20), `--workspace reference-bands`
  (18), `--workspace app` (177) all passing. `npm run check-state --workspace scripts` → ok.

**Decided NOT to build, and why - read this before redoing the same analysis:**

- **No in-app "delete my data" button.** The reviewer's own bar for TestFlight is "a support
  email that handles deletion requests is probably enough," and the app has no settings/account
  screen at all yet to put a button on. A real App Store submission (not just TestFlight) needs
  one, per Apple's account-deletion requirement - track that separately, don't treat this session
  as having closed it.
- **No crash reporting (Sentry or similar).** TestFlight's own crash reports and screenshot
  feedback are the accepted tool for a small beta; revisit before a public launch.
- **Cost/abuse controls beyond the existing quota are a human action, not code:** set a spend
  limit in the Anthropic console, and check Supabase's anonymous sign-in rate limit (Auth → Rate
  Limits) before sharing a TestFlight link widely. Anonymous identity alone was never meant to be
  a signup-abuse control (`docs/DEPLOYMENT.md` already said this) - anyone can mint a fresh
  account and quota window. Nothing in code closes this; it needs someone with dashboard access.
- **Hosted load measurement** - still unmeasured, still needs a human to actually run a 20s clip
  against the hosted Edge Runtime and watch it. The acceptance script above proves correctness,
  not load, on purpose - they're different questions.
- **Android** - no action. TestFlight is iOS-only and there is no Android pose extractor; both
  were already known, documented limitations, not new information from this list.

**What this means for you:** if you're the one sharing the TestFlight link next, do the two
dashboard checks above first (spend limit, rate limit) - those are the one item on this list that
is a real, live risk right now and nothing in this session's work protects against it.
