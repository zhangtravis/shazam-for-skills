# Session notes

Newest first. One entry per work session. Written for each other, not for Claude.
Plain language. If you use a term, use the real name of the thing.

Keep entries short enough to read in under a minute. If an entry needs more than that,
the detail belongs in `docs/` and the entry should link to it.

**The section that matters most is "What this means for you."** Everything else can be
reconstructed from `git log`. That part cannot.

For "what is true right now" rather than "what changed", read `STATE.md` instead.

<!-- PREPEND NEW ENTRIES DIRECTLY BELOW THIS LINE -->

## 2026-08-23 — Richard (picked up cold via the new onboarding doc; closed most of #39's self-grading gap)

**TL;DR:** Fresh session, no prior context - read `docs/AGENT-ONBOARDING.md`, `STATE.md`, this
file, then `gh issue list` (had to `gh auth login` first, wasn't set up on this machine) and
picked #39 with you: a clip could be registered as `role='reference'` and then run as an attempt
from the same `scripts/downloads/` folder, silently grading it against a band it helped define.
Landed the code-level guard the issue asked for; left one checklist item open on purpose. Full
writeup is in the [issue #39 comment thread](https://github.com/zhangtravis/shazam-for-skills/issues/39) - this is the short version.

**What changed**

- `analyzeAttempt.ts` now refuses to run any label carrying a `role='reference'` row for the
  skill unless you pass `--force` - fails loud (`self_grading_refused`) instead of quietly
  self-grading. Since the old no-args default was "every reference clip, as an attempt," the
  no-args invocation now does nothing without `--force`.
- `seedReferenceClips.ts`'s "no labels = register every mp4 in downloads/" default now requires
  an explicit `--all` flag.
- Verified both by hand against `free-throw-woman-left2` - the exact clip from the issue's
  repro, still sitting in `scripts/downloads/` today. Refuses by default; `--force` still
  produces a real, differentiated Claude critique (5/6 metrics OUT OF BAND), not a rubber-stamp.

**Found incidentally, worth knowing:** the live band (`776c9ec1-...`, same one named in #39) is
already built via `rebuildReferenceBand({ source: 'synthetic' })`, which only pools
`source='synthetic'` extractions - the 8 legacy `downloads/`-seeded reference clips (including
`free-throw-woman-left2`) all carry `source=null`, so they can't contribute to *today's* band
regardless of this fix. The exact repro can't reproduce against the current band. But
`extractReferencePoses.ts` still pools regardless of source and is still runnable, so the
underlying risk was real via that path - the new guard closes it for real rather than relying on
which script someone happens to run.

**What this means for you:** one #39 checklist item is deliberately still open - splitting
`analyzeAttempt.ts`/`seedReferenceClips.ts` onto separate source directories from the reference
side. I didn't do it because the guard above already prevents the actual harm regardless of
directory, and both scripts are explicitly marked deprecated/comparison-only already (the
production path - `ingest-references-ios` + the app/API attempt flow - already has full
directory separation, no folder in common at all). Left the issue open with that call spelled
out in case you'd rather it done anyway. Also noticed you (I'm guessing, based on the new
"Separately fixed" EAS-project-ownership paragraph in STATE.md's Blocked section) were working
in this file concurrently - I only touched the `#39` bullet and the "Last updated" line, nothing
else in that section.

**Gates run:** `npm test --workspace pipeline` (143 passing, unchanged) and
`npm run check-state --workspace scripts` (passing) before this push, per the rules.

**Same session, continued - tennis harvest tool (#36/#22), prioritized on your request:**

Landed stage 1 (SEARCH/DOWNLOAD) of #36's harvest pipeline - not the whole thing, just enough
for you to start pulling candidate tennis-serve footage today. New: `npm run harvest-youtube
--workspace scripts -- "<query or URL>" [--limit N] [--out label]`, backed by a pinned `yt-dlp`
in its own venv (`youtube-harvest/`, `uv venv --python 3.12 && uv pip install -e .` - `.venv/` is
gitignored like `extractor/`'s, only the `pyproject.toml` is committed). Deliberately did **not**
add a second from-scratch Python service - `yt-dlp` is a complete CLI already, called from a
Node script (`scripts/harvestYoutubeClips.ts`) the same way `pythonExtraction.ts` already shells
out to `extractor/.venv/bin/python`. See `youtube-harvest/README.md` for the reasoning and ADR
0002's tradeoff, which this doesn't reopen.

Ran it for real against `"tennis serve slow motion"` (`--limit 2`): pulled two real clips (a
35s instructional and a 16min ATP compilation), wrote `manifest.json` mapping each to its
YouTube URL/title/uploader/duration - #36's "committed, reproducible manifest" acceptance item.
Output lands in `scripts/harvest-inbox/<label>/`, gitignored and **not** `reference-inbox/` -
nothing here is reviewed. Watch a clip before trusting it, same rule as Flow-generated clips
(`docs/GENERATING-REFERENCE-CLIPS.md`); hand-move only the good ones into
`scripts/reference-inbox/tennis-serve/` once that skill exists.

**What this means for you:** this is only stage 1 of 6 in #36's design (search/download).
Segmentation, low-fps MediaPipe scoring, and automatic candidate selection (#36's own "stage 5
has no oracle yet") are still unbuilt - I didn't attempt them without more direction on what
"gold standard tennis serve" should mean. There's also no `tennis-serve` entry in
`content/skills.json` yet (phases, metrics, laterality config, drill catalog) - that's #22's
real work and needs domain input I don't have; I stayed scoped to "get footage onto disk." One
odd thing I noticed and left alone: two untracked scratch files, `scripts/_rotation-compare.ts`
and `scripts/_rotation-test.ts`, appeared in the working tree with today's timestamp - I didn't
create them and don't know where they came from. Didn't touch or delete them; worth asking about
if you didn't leave them running yourself. Same for an uncommitted change to
`app/modules/pose-extractor/ios/PoseExtractionHarness.swift` (adding `imageOrientation(forTransform:)`
- a real portrait-video rotation fix, mid-flight) - left untouched, not mine.

**Same session, continued again - actually collecting the review batch you asked for:** ran the
harvest tool for real against `"tennis forehand slow motion"` / `"tennis forehand technique
atp"` (→ `scripts/harvest-inbox/tennis-forehand/`, 11 clips) and `"tennis backhand slow motion"`
/ `"two handed backhand technique atp slow motion"` (→ `.../tennis-backhand/`, 10 clips) - 21
total, mostly ATP/WTA slow-motion singles and compilations, ~1.2GB on disk, gitignored. Found a
real bug doing this: one unavailable video in a search batch made yt-dlp exit non-zero, which
made the script throw *before* writing the manifest - so every clip that HAD already downloaded
in that run vanished from `manifest.json` even though the files themselves were fine on disk.
Fixed with `--ignore-errors` on the yt-dlp call plus a try/catch around it so a hard failure logs
and still salvages whatever's on disk, rather than losing the manifest; re-ran the query that hit
this and confirmed all 4 previously-orphaned entries came back. **What this means for you:** the
21 clips in `harvest-inbox/tennis-forehand/` and `.../tennis-backhand/` are ready for you to
watch - nothing curated yet, that's the next step together. Gates re-run clean after the fix
(`npm test --workspace pipeline`, `npm run check-state --workspace scripts`).

**Same session, continued a third time - you asked if I could visually find and trim just the
stroke from these, since most of the 21 are multi-minute tutorials/compilations, not clean 5-10s
reps:** yes - I can't watch video directly, but `ffmpeg -vf tile=...` into a grid-of-thumbnails
image is something I *can* read, so for each of the 21 I generated a coarse "contact sheet"
(1 frame per few seconds, tiled into a grid), looked at it, picked the window(s) that actually
show a clean stroke (no talking heads, no graphic overlays, no scene cuts), then `ffmpeg -ss/-to`
cut just that window. Output: 20 trimmed clips (9 forehand, 11 backhand, 5-27s each, 93MB total)
in `scripts/harvest-clips/tennis-forehand/` and `.../tennis-backhand/` (gitignored, still
UNREVIEWED by you - I'm judging "is there a clean visible stroke", not "is this good form").
Each folder has a `clips-manifest.json` mapping every trimmed file back to its source video
URL/title and exact start/end seconds - #36's "manifest maps clip to source and time range"
acceptance item, now actually satisfied instead of just the URL half.

**4 of the 21 source videos got skipped entirely** - no clip extracted, because the contact
sheet showed no clean isolated stroke to cut: `5arVdubK9Pg`/`kmwzGXRen3s` (talking-head
technique/analysis videos, no real swing in frame), `TdlXwYS_Neo` (real footage cuts off ~23s
into a reported 41s file, mostly a static loaded stance, not a swing), `53DI6ZSwUt4`/
`i1k8MLOsOwI` (coaching sessions - captions covering the frame, or a presenter holding up a
tablet rather than swinging). Also skipped as a source for extraction (but not deleted):
`qkQmT4fXKD8`, a real "back view" broadcast compilation - didn't process because the wide
broadcast angle makes the player small in frame, but flagging it since a back-view angle is
exactly what #40 (camera angle) would eventually want more of.

**What this means for you:** this was a judgment call on my part each time (frame-by-frame is
not exhaustive - I sampled every few seconds, so a short flash of something off-camera between
samples wouldn't show up). Treat `harvest-clips/` as a shortlist to confirm, not ground truth -
watch them for real before anything moves to `reference-inbox/`. If you want more clips pulled
from the same sources (some compilations, like the 35-minute `K49xtHv5VkQ`, have far more than
the 2 reps I grabbed) or want this contact-sheet-and-trim process turned into a reusable script
instead of the ad-hoc `ffmpeg` commands I ran by hand, say so.

## 2026-08-14 — Richard (tried the real device build, hit two real walls, then stress-tested the upload flow and found a real bug)

**TL;DR:** Spent the first half of this session trying to get the app running on a real iPhone -
first via EAS, then (your call, since we don't have a paid Apple Developer account) via local
Xcode with a free personal team. Both are now confirmed, hard-blocked for independent reasons
(details below) - neither is a quick fix. Rather than stop there, you asked me to stress-test the
new video-upload-flow work some other way, using a demo video. I simulated the app's exact code
path (real extraction, real native Swift stills-grabbing code, real API, real Supabase) end to
end with two real clips, and found a genuine, previously-unexecuted bug: the on-device
still-frame grabber was silently returning the same frame 4 times. Fixed and re-verified.

**The two build walls, for the record**

1. **Local Xcode** (`expo prebuild` + `xcodebuild`, with your personal Apple Team signing):
   confirmed to fail on Swift Package Manager needing tools version 6.2, while this Mac's Xcode
   16.2 only has 6.0 - and this hits identically for Simulator and device builds, so it's not a
   signing issue at all. Fixing it needs macOS Tahoe 26 + Xcode 26 (a full OS upgrade) - I didn't
   do this without asking first.
2. **EAS build**: got as far as Apple ID login (using Travis's paid account, since ad-hoc
   distribution to a real device needs one regardless of local toolchain issues) and stalled on a
   stale Keychain password. Upgraded `eas-cli` (was several versions behind) in case that was the
   real cause, but the login still needs Travis available to relay a 2FA code sent to his own
   device - I couldn't push this further myself.

**The bug, and how I found it without a device**

Wrote a **standalone `swift` script** (`docs/ondevice-parity/verify-extract-stills.swift`) that
runs the exact same `AVAssetImageGenerator` call as the app's native `extractStills` function, but
as a plain script with no Xcode project - so it isn't blocked by wall #1 above. Ran it against a
real demo clip at the 4 real phase timestamps `analyzeAttempt` had already computed for that clip.

**All 4 output images were byte-identical.** `AVAssetImageGenerator`'s default tolerance
(`.positiveInfinity` both directions) lets it snap every request to the nearest convenient
keyframe for speed - for this clip, every one of the 4 requested timestamps snapped to the same
frame. Every "phase" still in the app would have shown the same photo. Fixed with
`requestedTimeToleranceBefore/After = .zero` in `PoseExtractorModule.swift`, re-ran the script -
4 distinct images, each visually correct for its phase (checked the release frame by eye: ball
mid-air, arm at full extension).

**Then stress-tested the whole pipeline for real**, twice, with different clips: real MediaPipe
extraction (via `mac-reference-harness`, the literal same Swift code the app uses) → real
`submit-extraction` call → real corrected stills uploaded to real signed URLs → real
`mocapWorker`/`coachWorker` runs, including a real Claude call → verified the rendered stills and
flaw-callout circles were correct (including a real duplicate-timestamp case, where `setup` and
`dip` land on the same frame - handled gracefully, not a bug) → cleaned up all test data
afterward. Also found and fixed one small, real UI bug along the way: the upload-progress percent
never reset between attempts, so a second upload would flash the previous attempt's leftover 100%
before updating for real.

**What this means for you**

1. **The stills-extraction feature would have been completely broken on a real device** - every
   attempt's 4 photos identical - and nothing short of an actual run would have caught it, since
   it fails silently (no crash, no error, just wrong output). This is now fixed and independently
   verified twice with different clips.
2. **Building on a real device is still blocked**, but now for two specific, well-understood
   reasons instead of one vague one - see STATE.md's "Blocked" section. The realistic paths
   forward are: upgrade this Mac's OS (large, not attempted), get Travis to relay a 2FA code for
   the stalled EAS login, or wait until either changes.
3. **Cleaned up a few stray files this created**: a root-level `app.json`/`eas.json` got generated
   by mistake during the EAS troubleshooting (wrong directory) and were deleted; `expo prebuild`
   also flipped `app/package.json`'s `ios`/`android` scripts to the bare-workflow variants, which
   I reverted since that's a real workflow decision, not mine to make unilaterally. `app/ios/` is
   still on disk locally (gitignored) if you want to keep poking at the Xcode build yourself.
4. **Found, incidentally**: real `mocap-worker`/`coach-worker` processes have been running in the
   background on this machine since Sunday 10AM - not started by me. They picked up and processed
   some of my test queue messages in real time alongside my own manual test runs (harmless -
   idempotent, just created one duplicate DB row I had to clean up), but worth knowing they're
   there if you didn't intend to leave them running.

## 2026-08-09 — Richard (quality pass: docs cleanup, laterality re-investigated, video stopped uploading)

**TL;DR:** Same day as the two entries below, continued straight through on your request for a
quality/correctness pass over everything from those two sessions. Four things landed: (1) every
`.md` file describing the extraction architecture got checked and fixed where stale, (2) the
on-device Swift/TS code got a real review pass (found and fixed a real bug, not just style), (3)
the laterality fix got revisited and a genuinely important bug surfaced - 3 of the pipeline's own
real-clip test fixtures had drifted from the current extractor - and (4) the attempt video now
never reaches Supabase at all; only 4 small stills do. Everything below that could be tested
without a real device build, was - including a real run against the live Supabase project, not
just mocks.

**Docs**

- Root `CLAUDE.md`, `README.md`, and `docs/ARCHITECTURE.md` all still described Python/browser
  extraction as current - all three rewritten. `docs/ARCHITECTURE.md`'s "Out of scope" section
  used to call on-device extraction "a decided-against feature," the exact opposite of current
  reality - replaced.
- ADRs 0001, 0002, 0010, 0012, 0014 got their Status lines updated to point at ADR 0015 as the
  decision that superseded or partially superseded them - their own Context/Decision text is
  untouched, per this repo's "ADRs are historical, don't rewrite" rule.
- New READMEs for `app/modules/pose-extractor/` and `mac-reference-harness/` - both were
  undocumented production tools.

**Laterality (#42) - a second, more important finding**

Re-investigating this from scratch (visual frame inspection, occlusion-coverage analysis,
comparing raw/canonical/trimmed landmark data directly) surfaced something bigger than the margin
recalibration from earlier today: **3 of the 8 `pipeline/test/fixtures/real-clip-*.json` files had
drifted from what the current `extract_poses.py` actually produces.** `right2` was the worst case
- the checked-in fixture showed only 70/144 frames tracked (feeding a phantom "single_limb"
laterality read and an entire family of tests asserting "loses tracking after 2.94s"); a fresh,
independently-verified-deterministic extraction shows 144/144, fully tracked. All 3 stale fixtures
were regenerated and every dependent test re-pinned to the corrected values. With correct data,
6/8 clips resolve confidently and correctly (up from an effective 5/8 before). The remaining 2
correctly abstain - traced to real, visually-confirmed issues in the source footage itself (a
likely-mislabeled/ambiguous stock clip; a shooter whose arm is occluded for 60% of the clip), not
an algorithm gap. A multi-signal combination approach was tested and explicitly rejected: it would
have "fixed" both remaining clips but broken `free-throw-back`'s already-correct abstention.

**Video stays local now**

You asked for this explicitly: the attempt video should never reach Supabase, only the results of
extraction/processing. Implemented: the app now extracts 4 raw JPEGs on-device at the phase
timestamps (`app/modules/pose-extractor`'s new `extractStills`, using `AVAssetImageGenerator`) and
uploads only those - to a new `attempt-stills` bucket (migration `0010`, applied). Both workers
download from there instead of a video; the skeleton overlay is still drawn server-side (moving
that on-device too is flagged as a future follow-up, not done). The "Upload & process" button/copy
in the app is unchanged, per your instruction - only what happens underneath changed.

**What this means for you**

1. **Verified for real, not just typechecked**: I ran the actual flow against the live Supabase
   project - created a real attempt, got real signed URLs back, uploaded real JPEGs, ran both
   workers for real (including a real Claude call), confirmed the rendered stills looked correct,
   and confirmed the raw stills were deleted after `'complete'`. Test data was cleaned up
   afterward - nothing should be left in the live project from this.
2. **`video_clips.storage_path` is now a placeholder for attempt rows** - the column is `not
   null` so it still gets a well-formed value, but nothing is ever uploaded there anymore. Known,
   documented debt (see `docs/ARCHITECTURE.md`'s data-model section), not an oversight. A real
   fix is a schema migration, out of scope for this pass.
3. **The 2 remaining laterality-fragile reference clips should be replaced**, not further
   algorithm-tuned - see `ondevice-parity-findings.md`'s latest update for exactly which ones and
   why.
4. Still true from earlier today: the actual `app/` binary has never been built on this machine.

## 2026-08-09 — Richard (laterality fix #42: root-caused and closed the flip mechanism)

**TL;DR:** Same session as the on-device integration below, continued straight through per your
instruction. The on-device parity experiment's "Recommendation" section named the exact fix -
trim before resolving laterality, and recalibrate a margin threshold that was too permissive. Both
are now in `pipeline/`, tested, and re-verified against the same 8-clip data that originally found
the problem.

**What changed**

- New `longestLateralitySegment` (`pipeline/src/validity.ts`) - a ZERO-gap-tolerance longest run of
  detected frames, used only to decide which frames laterality resolution trusts. Deliberately
  stricter than the existing `longestDetectedSegment` (renamed-in-place with a new optional
  `maxGapFrames` param): that function's gap-bridging is correct for "does a shot exist in this
  clip" but was actively wrong here - on `free-throw-woman-right`, the camera pans away after
  release and MediaPipe keeps returning isolated, plausible-looking detections on the empty
  background, which gap-bridging was designed to reach past a real dropout and re-admit. Wired into
  the three places that resolve laterality in production: `analyzeAttempt.ts`, `renderable.ts`'s
  `deriveRenderableClip` (so every reference clip and every renderer gets it too), and
  `reference-bands/rebuildBand.ts`.
- `CONFIDENCE_MARGIN_RATIO` raised 1% → 5% (`pipeline/src/laterality.ts`). Measured, not guessed:
  the two clips that flipped sides between Python and iOS extraction both cleared the old 1% floor
  (1.1% and 2.2%), while every clean clip in the 8-clip set sits at 13%+ - a wide gap with real
  room in it.
- Updated two tests that were asserting the OLD (wrong) behavior as correct: `analyzeAttempt.test.ts`'s
  woman-right case now expects `ambiguous_laterality` instead of a confident pick;
  `realClipCoverage.test.ts`'s woman-left3 case now expects `lateralityConfident: false`. Both
  document why the new behavior is right, not just what changed.
- `scripts/ondeviceParityCompare.ts` now prints each platform's side/margin/confidence and marks a
  metric comparison `ABSTAIN` (not `FLAGGED`) when either platform isn't confident - comparing
  metrics from a pick neither platform trusts was never a real divergence question.
- `ondevice-parity-findings.md`, `docs/PIPELINE.md`, ADR 0015: all updated with the re-run numbers
  rather than left describing the bug as still-open.

**What this means for you**

1. **Re-run any comparison tooling using `content/skills.json`'s current `CONFIDENCE_MARGIN_RATIO`**
   if you have anything hardcoding the old 1% - I didn't find any outside `pipeline/` itself, but
   didn't exhaustively grep every script.
2. **`free-throw-woman-right` and `free-throw-woman-left3` will now (correctly) report
   `ambiguous_laterality` / get excluded from band-building** instead of contributing a
   possibly-wrong-arm measurement. This is the fix working as intended, not a regression - if you
   see either flagged, that's expected.
3. **One honest residual, not swept under anything:** `woman-right`'s confidence classification
   isn't perfectly symmetric across a re-run of Python vs. the original iOS run (python 3.83% not
   confident, iOS 10.21% confident, on independently-re-extracted landmarks of the same clip) - see
   the findings doc's "Update: the fix, verified" for the exact numbers and why I didn't chase the
   threshold higher just to force that one clip clean.
4. Nothing else in the on-device integration below changed - this landed as a second, separate
   commit per your instruction, after the first was pushed and confirmed working.

**Verified this session**

- `npm test --workspace pipeline` → **143/143**. `npm test --workspace reference-bands` → **7/7**.
  All other workspaces unaffected, re-ran full suite: 218/218 passing (`scripts`'s pre-existing
  RLS-env-var skip aside).
- `npx tsc --noEmit` clean in `pipeline`, `reference-bands`, `scripts` (unchanged pre-existing `api`
  mock-typing error, not touched by this work).
- Re-ran `scripts/ondeviceParityCompare.ts` against the ORIGINAL saved 8-clip landmark data (not
  new synthetic numbers) - real before/after comparison, not a claim.
- `npm run check-state --workspace scripts` → ok.

## 2026-08-09 — Richard (on-device MediaPipe extraction is now the production path — ADR 0015)

**TL;DR:** Spent the prior session proving on-device MediaPipe (official iOS SDK, no third-party
RN wrapper) is production-viable: 6/8 real clips match the Python server pipeline closely, the two
that didn't were root-caused to a pipeline-level margin bug (not a platform difference - confirmed
by re-testing on Python's own data alone), cross-device numbers are bit-identical, and a real Expo
Native Module bridge adds zero measurable divergence. This session turned that into real
production code: a native module, a Mac-side reference-ingestion tool sharing the exact same
Swift source, and the full api/worker/app wiring - so reference clips (Mac) and attempts (iPhone)
now run the identical extraction implementation, which was the whole point.

**What changed**

- `app/modules/pose-extractor/` — real Expo Native Module (Swift, official `MediaPipeTasksVision`
  pod, CPU delegate default). `mac-reference-harness/` — a separate Xcode project whose
  `project.yml` points straight at that module's Swift files (same file, two targets - no copy to
  drift). `scripts/ingestReferencesIOS.ts` replaces `ingestReferences.ts` for new reference clips.
- `api/`: new `POST /v1/attempts/:id/submit-extraction` takes raw on-device landmarks and
  re-derives the diff server-side (never trusts the client's numbers) before persisting. `/submit`
  now only triggers still-rendering, not extraction.
- `workers/mocapWorker.ts`: no longer runs Python extraction for attempts - it's now a small
  stills-only worker reading an already-persisted `pose_extractions` row.
- `app/`: `uploadAndProcess` now extracts + validates on-device before ever hitting the network;
  an invalid attempt (e.g. no shot detected) never leaves the phone.
- `extractor/` (Python) and its callers are marked deprecated in header comments, not deleted or
  behavior-changed - Travis's existing workflows still work exactly as before.
- New migration `0009`: `pose_extractions.extraction_source` column, `render_stills_jobs` queue.
- `docs/decisions/0015-on-device-ios-extraction.md` has the full decision + evidence; the raw
  experiment log is `ondevice-parity-findings.md`.

**What this means for you**

1. **New reference clips should go through `npm run ingest-references-ios <skill>`, not the old
   `ingest-references` script.** The old one still works and is fine for comparison experiments,
   but nothing new should treat it as the source of truth going forward.
2. **The actual `app/` binary was never built and run end-to-end this session** - this machine's
   Xcode 16.2 can't satisfy Expo SDK 57's Swift-tools-6.2 requirement. Everything short of that
   (the native module alone in the Simulator, the api/workers wiring, all unit tests) is verified;
   the full JS+native app has not been. First real EAS dev build for this app should be treated as
   the first real test of the whole path, not a formality.
3. Laterality (#42) is still open - 2/8 clips still flip - and is what I'm picking up next. Not a
   platform issue, a pipeline margin-calibration issue; see ADR 0015 and STATE.md's "In flight".
4. GPU delegate is still CPU-only by default in production - it crashes hard in the iOS Simulator
   (real Metal limitation), so nobody's actually run it on a physical device yet. Worth checking
   once you have the app on a real phone; may just be a speedup with no accuracy change, but that's
   still an inference, not a measurement.

## 2026-08-08 — Richard (upload chase resolved: it was never a fixable JS bug, moved to an EAS
development build to restore the native upload API SDK 54 doesn't have)

**TL;DR:** Four upload "fixes" in a row hadn't worked because none of them could work - the app
was missing a real capability, not running buggy JS. Found by reviewing this session's own commit
history on the user's suggestion: the ORIGINAL `app/lib/upload.ts` used `File.upload()` (native
streaming, real progress, no memory tricks) and that's what the user remembered working. It was
removed during the SDK 57→54 downgrade because `expo-file-system` only gained that API in a
release newer than 54. Bumped back to SDK 57 and set up an EAS development build instead of
continuing to patch around the gap.

**The chase, for the record (each looked like "the fix" until actually run):**
1. `new Blob([await file.arrayBuffer()])` - throws outright, RN's Blob polyfill can't construct
   from raw JS data.
2. `fetch(file://uri).blob()` then `fetch(uploadUrl, {body})` - worked for at least one clip, then
   hit "Network request timed out" for both a large library-picked clip and (confirmed by the
   user) a normal 720p recording - not a size problem specifically.
3. Same Blob via raw `XMLHttpRequest` (explicit timeout, real `xhr.upload.onprogress`) - same
   symptom, no improvement.
4. A raw `ArrayBuffer` XHR body was considered and rejected without shipping it: read RN's own
   `convertRequestBody.js` directly - an ArrayBuffer body gets synchronously base64-encoded on the
   JS thread before sending. Worse for a large file, not better.

None of these were wrong reasoning, exactly - each was a real, working RN pattern in general, just
not for this. The actual fix was recognizing the pattern: every attempt was trying to reconstruct
"stream a big file to a URL reliably" using web-platform primitives RN's bridge doesn't handle as
well as a real native upload task does, because the real native upload task (`File.upload()`) was
the one thing removed by the SDK downgrade.

**What changed**

- `app/package.json` back to `expo ~57.0.8` (same process as the downgrade, reversed:
  `expo install --fix`, then a clean `node_modules`/lockfile reinstall - `expo-doctor` 20/20).
- `app/lib/upload.ts` restored to `File.upload()`, keeping the caller-supplied `mimeType` fix from
  later (the original hardcoded `video/mp4`; `mimeTypeFor()` correctly sends `video/quicktime` for
  iOS's real `.mov` output - that later fix had to survive the revert, and does).
- `app/app.config.js`: two new plugins SDK 57 requires (`expo-image`, `expo-status-bar` - couldn't
  auto-write since this is a dynamic config); `owner`/`extra.eas.projectId` linking to an EAS
  project that already existed for this app (`@rgu0114/shazam-for-skills`, presumably the original
  hackathon plan's "insurance scaffold build," never actually used); `ITSAppUsesNonExemptEncryption:
  false` (flagged by `eas build` - no custom encryption here, so the honest answer). New
  `app/eas.json` - one `development` profile (`developmentClient: true`, `distribution: internal`).
  `expo-dev-client` installed, required for that profile.
- Also fixed two small light-theme leftovers found while touching this: `app.config.js`'s
  `backgroundColor`/`userInterfaceStyle` and `_layout.tsx`'s `<StatusBar>` were both still at their
  original dark-theme values (white status bar icons, dark splash) - now light/`dark`, matching
  the actual theme pivot from earlier this week.

**What this means for you**

1. **`eas build --profile development --platform ios` needs to run once, interactively, in your
   own terminal.** Ran it here `--non-interactive` and it failed cleanly: this project's iOS
   credentials (distribution cert + provisioning profile) have never been created, and EAS can't
   generate them without your Apple ID auth (2FA included) - not something scriptable from here.
   Once you've done that once, credentials are stored on EAS's servers and later builds (mine or
   yours) can run non-interactively.
2. Once the build finishes, install it on your phone via the link/QR EAS gives you - it replaces
   Expo Go for this app going forward. Start the dev server with `npx expo start --dev-client`
   (not plain `expo start`) - `cd app` first still applies, same reasoning as before.
3. This should be the last upload fix needed - `File.upload()` doesn't have the Blob/base64/timeout
   problems every SDK-54 workaround hit, by construction, not by another guess.

## 2026-08-08 — Travis (#3 reopened: storage RLS was open to anon the whole time)

**TL;DR:** The 3 red tests in `rlsIsolation.test.ts` were not a flaky test or a missing
migration. Anyone holding the publishable key could list `video-clips` and download every
attempt video in the project. Fixed by `0008`, applied, suite is 12/12. The cause is a trap
that will catch us again if nobody knows about it, so read the next section.

**Do not replay `0002_storage_policies.sql`. It re-opens the hole.**

`0004` closed #3 by *dropping* `0002`'s three blanket `to anon, authenticated` policies and
adding two scoped ones. But RLS policies are PERMISSIVE, which means they OR together —
access is granted if ANY policy allows it. So `0004` never restricted anything by adding its
policy. It restricted only by dropping `0002`'s.

`0002` is written to be re-runnable (`drop policy if exists` + `create`). Replaying it
faithfully recreates all three anon grants, and it has no idea `0004`'s policies exist, so it
leaves them alone. Measured on the live database today: all nine policies present at once.
Every sign said `0004` was applied. It was. It just wasn't doing anything.

I don't know which of us replayed `0002` or when, and I'm not trying to find out — the
lesson is structural. Two migrations can each be individually correct and idempotent, and
still be mutually destructive when replayed out of order.

**What I actually changed**

- `supabase/migrations/0008_reassert_storage_access_scoping.sql`, applied by hand via the
  dashboard. Drops `0002`'s three policies, drops four dead policies for hackathon-era buckets
  (`user-attempts`, `pipeline-outputs`, `reference-videos` — none of those buckets exist),
  and recreates `0004`'s two verbatim. Every `create` is now preceded by its own
  `drop policy if exists`, so `0008` can be replayed safely. That also settles the `0004`
  idempotency item STATE.md was carrying.
- `docs/session-notes-archive.md` is new. This file hit the 15-entry cap, so the three oldest
  entries (2026-07-29, and both 2026-07-30 early ones) moved there. `check-state` told me to;
  nothing was deleted.

**Richard: we both wrote `scripts/pythonExtraction.ts`, and I kept mine. Sorry.**

Your `e83cb3c` (ADR 0012) and my #38 landed as an add/add conflict on the same filename. I
merged rather than rebased, so both histories are intact. What I did with each file:

- `pythonExtraction.ts` — **mine** (173 lines, async `execFile`, 13 tests, an
  `isExtractorInstalled()` preflight, and it converts `extractReferencePoses` and
  `devtools/review` too). Yours was the same idea at 66 lines with no tests. Nothing about
  yours was wrong; mine was just further along. **Your API is gone** — `extractLandmarksPython`
  is now `extractClipLandmarks`, async, and returns diagnostics via an `onDiagnostic` callback
  instead of parsing stderr.
- `analyzeAttempt.ts`, `ingestReferences.ts`, `mocapWorker.ts`, `mocapWorker.test.ts` — mine,
  after checking your diffs line by line for anything beyond the extraction swap. There wasn't
  any, so nothing of yours was lost here.
- `renderKeyFrameStills.ts`, `renderAnnotatedFrame.ts`, `coachWorker.ts`, `workers/package.json`
  — **yours, untouched.** The concurrent still-rendering race fix and the coachWorker
  re-download overlap are entirely your work and are in.
- Your `VISIBILITY_TIMEOUT_SECONDS` 120 → 60 carried over into my `mocapWorker.ts`. Mine had
  left it at 120 by omission, not on purpose, and your reasoning was measured.
- `docs/ARCHITECTURE.md` — merged. Your Chromium `CONTEXT_LOST_WEBGL` warning stayed, retitled,
  because we keep `browserExtraction.ts` as #12's oracle. Your "not fully closed everywhere"
  paragraph went, since every caller is converted now.
- `STATE.md` — merged. Your on-device iPhone verification, the light theme, the `extractor/`
  pytest count and the ~23-25s end-to-end figure are all still in "Works today".

If you'd rather have your version back for any of these, say so and I'll revert that file
specifically — it is all in `git log`, nothing was squashed away.

**What this means for you**

- **If you have applied migrations by hand, `git pull` and apply `0008`.** Until you do, your
  view of the database is the broken one. Verify with `npm test --workspace scripts --
  test/rlsIsolation.test.ts` — it needs `SUPABASE_PUBLISHABLE_KEY` in `scripts/.env`.
- **A gotcha that cost me 20 minutes:** run that suite through npm, not
  `npx vitest --root scripts`. `dotenv/config` resolves `.env` from the cwd, not from the test
  file, so the vitest form fails with a bogus `SUPABASE_URL is not set`.
- **Nothing you built is affected.** No behaviour changed for any working code path. Uploads
  are authorized by signed-URL signature rather than RLS, every server path uses the service
  key (`BYPASSRLS`), and `app/` holds no Supabase client at all. I checked before dropping.
- **Worth knowing even though it changes nothing today:** `video_clips.user_id` is NULL on all
  24 attempt rows, because nothing populates it until auth (#4) lands. `can_read_clip` tests
  `user_id = auth.uid()`, and `NULL = <anything>` is NULL, not true, so every real attempt is
  currently readable by the service key only. That fails closed, which is fine. But it means
  the ownership scoping is vacuous right now — the isolation suite passes only because it
  seeds `user_id` itself. Don't read 12/12 as "ownership works in production". It works in
  the test, on data the test manufactured.

## 2026-08-08 — Travis (#41: phase detection stalled on `real-clip-free-throw-right2`)

**TL;DR:** One number changed — the phase detector's smoothing window, 5 frames to 9. That
fixed #41 and took the `elbowAngle` band from 61° wide to 22.3°. The interesting part is what
it was NOT: I tried three plausible fixes first and all three were wrong, and the reason they
were wrong is worth knowing before anyone touches `keyEvents.ts` again.

**What was actually broken**

`right2`'s shooter holds a stance for ~20 frames before dipping, so `kneeAngle` there is a flat
noisy plateau (165–172°) rather than a clean ramp. The backward walk that finds `setup` starts
at `dip` and stops at the first reversal. A **1.0° jitter** at frame 25 survived the 5-frame
smoothing and read as a genuine local max, so the walk stopped on its very first comparison and
`setup` collapsed onto `dip`. `elbowAngle` then got read at 158.6° — an arm hanging straight
down — against 97.5 and 99.7 on the other two side-view clips.

The `dip: 25` everyone assumed was wrong is actually **correct**. I checked: the nearest smoothed
wristY local max before release really is frame 25, and the next one back is frame 8. Only the
`setup` walk misbehaved.

**Three fixes that don't work** (please don't re-try these)

1. *Edge-clamp the smoothing window instead of truncating it at `startFrame`.* Changes nothing
   on any of the four fixtures. The comment in `keyEvents.ts` about window asymmetry is real but
   it is not this bug.
2. *Require the descent to persist k frames before committing to a reversal.* Fixes `right2`
   but sends `free-throw-right`'s `setup` from 79 to 65 — `elbowAngle` 97.6° → **173.3°**. It
   re-extends onto an earlier peak, which is exactly the failure `docs/PIPELINE.md` §6.1 calls
   "wrong approach B."
3. *Redefine `dip` as the nearest knee-angle minimum (deepest leg load) instead of the wrist's
   lowest point.* Looks great on paper and fixes `right2`, but on `woman-right` it lands on
   frame 87 — one frame before release — because the knee plateau near release wiggles too.

**Why no threshold can work, which is the part worth remembering**

On `free-throw-right` the **correct** setup is a 1.6° bump on its plateau. On `right2` the
**wrong** setup was a 1.0° bump on its plateau. Nothing that filters by magnitude, prominence,
or persistence can separate 1.6° from 1.0°. The plateau has to be smoothed flat *before* the
reversal search runs. That is why the fix is the window width and not a smarter stop condition.

Window sweep, `elbowAngle` SD across the three side-view fixtures:
5 → 33.1 (broken), 7 → 11.0, **9 → 11.2**, 11 → 12.1, 15 → 31.4 (real motion smoothed away).
I took 9 over 7's marginally better number because 9 sits mid-plateau and 7 is one step from
the cliff at 5.

**What changed**

- `pipeline/src/keyEvents.ts`: new `SMOOTHING_WINDOW = 9` constant, with the sweep and the
  "no threshold can work" reasoning written into the comment so it doesn't get re-litigated.
- `docs/PIPELINE.md` §6.2: the guide said "on the order of a 5-frame window" and that advice
  caused this bug — now 9, with the two-timescales sizing rule. §6.4 gained a caveat: `setup
  === dip` is legitimate for a no-dip shooter, but it is *also* what a stalled walk looks like,
  and here is how to tell them apart.
- `pipeline/test/keyEvents.test.ts`: new real-clip regression on `right2`. Also rebuilt the
  synthetic dribble-bounce series — its "real dip" was a one-frame spike, which is precisely
  what a moving average is meant to erase, so pinning an index on it measured the smoothing
  width rather than the property under test. It is a multi-frame bump now.
- `pipeline/test/keyEventsSmoothingBoundary.test.ts`: its series was 14 frames, which a 9-frame
  window nearly spans, making every smoothed value an average of most of the clip. Lengthened
  to 34 frames, same V-at-release shape.
- `pipeline/test/bandConfidence.test.ts`: the tripwire the previous session left ("this
  assertion INVERTS when #41 is fixed") duly inverted. `elbowAngle` is `'ok'` now, and I added
  an assertion on the band's actual half-width so the test still has teeth beyond the label.
- Four regression anchors moved with the fix: `free-throw-right` is now
  `{setup: 75, dip: 94, release: 116, followThrough: 123}`, was `{79, 95, 116, 123}`.
  `elbowAngle` 97.6° → 97.5°, `kneeBend` 148.0° → 149.0°.

**Verified:** `npm test --workspace pipeline` = 136 passed. `coach` 18, `supabase-client` 7,
`api` 13, `workers` 16 all still pass. `npm run check-state --workspace scripts` = ok.

**What this means for you**

1. **Any stored `reference_bands` row is now stale** — phase indices moved, so the metrics read
   at them moved. `npm run rebuild-band --workspace scripts [skill]` re-derives without a
   re-ingest. Nothing breaks if you forget; the band is just wrong in a way nothing warns about.
2. **If you have phase indices written down anywhere from before today, they moved.** Only
   `setup` and `dip` — `release` is a global extremum and `followThrough` a fixed offset, so
   both are unchanged on every fixture.
3. **This bears on #12.** #12's open question is why the native and WASM engines disagree, and
   STATE.md records the cause as "phase detection landing on different frames (`setup` off by 10
   on flow-left)." `setup` off by 10 on a noisy plateau is the same signature as this bug. Worth
   re-measuring that drift against the wider window before hunting ffmpeg normalization — the
   answer may have partly changed underneath you.

**Left undone, deliberately:** `right2`'s `dip` (frame 25) still has near-straight legs, so its
`kneeBend` reads 165.9° against 149.0 and 134.2. The band still rates `ok` (SD 15.9, ceiling 25)
so it is not urgent. It is a genuinely different problem from #41: this shooter's wrist has no
reversal at all between the shot pocket and release, so "lowest wrist before release" lands on
the bottom of the arm swing. Fixing it means changing what `dip` *means*, which per
`docs/PIPELINE.md` §6.4 is a phase-declaration decision and not a detector tweak. Not filed as
an issue — your call whether it deserves one.
## 2026-08-08 — Travis (#38: one extractor for reference clips and attempts)

**TL;DR:** Every extraction path in the repo now runs the Python extractor. The WASM/Chromium
harness is no longer called by anything. That closes #38's code half — but it also surfaced
the thing #38 was worried about: the two engines measurably disagree, by up to 2.6x a metric's
tolerance. That divergence was previously landing in real users' coaching as if it were a form
error, because the band was already built natively while attempts ran under WASM.

**What changed**

- New `scripts/pythonExtraction.ts` — the single entrypoint, `video path -> FrameLandmarks[]`.
  Lifted out of the private helper inside `ingestReferences.ts`, same way `browserExtraction.ts`
  was once lifted out of `analyzeAttempt.ts`. 13 tests.
- Five callers swapped: `workers/mocapWorker.ts`, `scripts/analyzeAttempt.ts`,
  `scripts/ingestReferences.ts`, `scripts/extractReferencePoses.ts`, `devtools/review/server.ts`.
  No branching on job type anywhere between decode and `FrameLandmarks[]`.
- `mocapWorker.ts` lost its static file server, its Chromium session, its `WORKER_EXTRACT_PORT`
  and its SIGINT teardown. `ExtractJobDeps` is now just `{store, queue}` — no `page`, no
  `baseUrl`. It fails fast at startup with setup instructions if the venv is missing, rather
  than erroring every job.
- `devtools/review` likewise dropped `DEVTOOL_EXTRACT_PORT` and its session. The cross-origin
  canvas-tainting hazard its comment described is gone with it — nothing reads pixels out of a
  `<video>` element any more.
- **ffprobe is still the frame-rate authority.** `probeVideo`'s fps is passed to the extractor
  as `--fps` rather than letting it fall back to OpenCV's `CAP_PROP_FPS`. Deliberate: it makes
  the pose engine the only variable that changed, so the numbers below are attributable.

**The numbers, because "it works" would be the wrong claim**

Same clip through both engines, metric delta as a fraction of that metric's
`content/skills.json` tolerance — the unit `extractor/README.md` asks for, since landmark
deltas can't tell you whether a difference moves `diffMetric`'s verdict:

| Clip | Detection | Phases | Worst drift |
|---|---|---|---|
| `flow-2026-08-02-right.mp4` 720p CFR | 240/240 both | within 2 frames | 50% |
| `flow-2026-08-02-left.mp4` 720p CFR | 240/240 both | `setup` off by **10 frames** | **262%** |
| `IMG_0073.MOV` 4K iPhone | 159/159 both | within 1 frame | 44% |

Both engines see every frame. They disagree about *which frame* a phase starts on, and phase
detection amplifies a small landmark difference into a large metric one. Also: 5-9x faster
(76s → 10s; 52s → 8.8s).

**What this means for you**

- **You need the extractor venv now, or nothing extracts.** `cd extractor && uv venv --python
  3.12 && uv pip install -e ".[dev]"` then `npm run fetch-model --workspace scripts`. Previously
  only `ingest-references` needed it; now every path does, including `mocap-worker`. README
  updated.
- **Stop running `npm run server` before extraction commands.** It isn't needed by any of them.
  It still exists solely so the browser extractor can be run as #12's oracle.
- **`browserExtraction.ts`, `extract.html` and `staticServer.ts` are orphaned but I did NOT
  delete them**, even though #38's last acceptance box says to. They are the only oracle #12
  can grade the native extractor against, and that grading isn't finished — deleting them now
  would throw away the measuring stick before taking the measurement. Delete when #12 closes.
- **If you have a `mocapWorker` invocation or test that passes `page`/`baseUrl`, it won't
  typecheck.** `ExtractJobDeps` shrank.
- **Any `pose_extractions` row for an attempt written before today was measured on the other
  instrument.** Re-extract before comparing anything old against a current band.

**Found while running the suites, not fixed, unrelated to this work**

- `rlsIsolation.test.ts` now runs (the publishable key is set) and is **3/12 red**: B can sign
  A's attempt clip, B can reach a frame from A's extraction, and a client INSERT policy exists
  on `storage.objects`. These are assertion failures, not env errors. Worth someone's attention.
- `api/test/attempts.test.ts` still fails `tsc` on a stale `VideoClipRow` mock (already in
  STATE.md).


## 2026-08-08 — Richard (continued: attempts render progressively instead of one all-or-nothing
wait, and attempt videos no longer live in the cloud forever)

**TL;DR:** Two changes, both scoped narrowly on purpose. First, the app now shows an attempt's
stills and phase comparisons as soon as extraction finishes instead of waiting for Claude's
coaching call too — that call is now the dominant ~13-15s chunk (ADR 0012), and roughly 40% of
the response was already sitting there unrendered. Zero API changes needed. Second, a user's
recorded video now has exactly one durable home — their device, not Storage forever — since
nothing server-side reads the uploaded video again once an attempt completes.

**Progressive loading (ADR 0013).** `session.tsx` used to gate the whole
`AttemptComparisonCard` behind `status === 'complete'`. It now renders as soon as
`attempt.extraction` exists (`'analyzing'`). Inside the card, each phase's stills show
immediately (driven by `extraction.phases`, not `diffs`), the metric comparison for a phase
shows a "Comparing to reference…" spinner until its diff lands, and the coaching text/drills
show "Getting your coaching feedback…" until `coachOutput` lands. `ProcessingBar` is unchanged —
it still answers "how far through the pipeline", the card's spinners answer "which piece of
THIS attempt isn't ready yet."

**Video cleanup + local storage (ADR 0014).** `coachWorker.ts` best-effort-deletes an attempt's
video from the `video-clips` bucket right after marking it `'complete'` (after, not before — a
delete failure can't turn a successful attempt into an error, and isn't retried).
`app/lib/localVideoStorage.ts` moves a freshly recorded clip into `Paths.document` (durable,
OS won't purge it) before it's ever uploaded, so deleting the cloud copy doesn't risk leaving the
user with no copy at all. Only applies to recorded clips, not library-picked ones (already
permanent in Photos), and only to the success path — an `'invalid'`/`'error'` attempt keeps its
video, since that's arguably the more useful case to keep for debugging.

**What this means for you:** Nothing breaks on your side of the app — this only touches
rendering (additive, the card already handled null `diffs`/`coachOutput` silently) and worker
cleanup (server-side only). One real cost, not hidden: `devtools/review`'s scrub player loses
attempt-video playback once an attempt completes — its per-phase stills still work, only raw
frame-by-frame scrubbing of the original video is gone for completed attempts. If you're
debugging a completed attempt and reach for the scrub player, that's why it's empty now.

**Verified this session**

- `workers` test suite: 17 passing (2 new — video deleted after `'complete'`, and deletion
  failure doesn't block marking the attempt complete)
- Video-cleanup verified live against the real project: uploaded a clip, ran both real workers,
  confirmed the object existed beforehand and `downloadObject` genuinely fails ("Object not
  found") immediately after `'complete'`, while `pose_extractions`/`attempt_evaluations`/
  rendered stills all still exist
- `npx tsc --noEmit` clean; `npm run check-state --workspace scripts` → ok

## 2026-08-08 — Richard (continued phone testing: upload finally works, a duplicate-evaluations
crash traced to worker redelivery, and the validity gate redesigned around real shot content)

**TL;DR:** Three more real bugs found by actually using the app on a phone, each different in
kind: a wrong assumption about how React Native's `Blob` works (third attempt at the upload fix -
finally correct), a data-integrity gap that had been silently accumulating duplicate rows all
session, and a validity-gate design flaw that rejected a genuinely valid attempt for having dead
time in the clip. The last one surfaced a real, more-severe-than-documented instance of the
already-tracked #41 phase-detection bug.

**Upload, third time.** `new Blob([await file.arrayBuffer()])` (last session's fix) throws
outright on this RN version: "Creating blobs from 'ArrayBuffer' and 'ArrayBufferView' are not
supported" - RN's Blob polyfill doesn't support constructing a Blob from raw JS data at all, full
stop. What actually works, and is RN's own long-standing pattern for this: `fetch()` a local
`file://` URI and take `.blob()` off the Response - native-level special-case handling for local
files, backed by a real native blob reference rather than JS heap data. `app/lib/upload.ts` no
longer imports `expo-file-system` at all for this. Confirmed working live.

**Duplicate `attempt_evaluations` rows crashed the app's history list** ("two children with the
same key") the first time a long clip was tested. Root cause: `pgmq` redelivers a message if the
worker holding it dies before archiving (a crash, a kill, a restart mid-processing - this exact
session has had its background worker processes killed by the environment repeatedly), and
reprocessing wrote a NEW `attempt_evaluations` row instead of superseding the old one. Confirmed
live against the real project: 7 of 14 clips for `basketball-free-throw` had two evaluation rows
each, matching every clip ID in the crash log exactly. Fixed in
`SupabaseStore.listAttemptEvaluationsForSkill` - dedupes to the latest evaluation per clip
(fetches a wider page before deduping so `.limit()` still returns the right count of *distinct*
clips). The underlying redelivery-causes-a-second-row gap is real and not fixed here (would need
the worker to check for/supersede an existing evaluation, not just this read-side symptom) - a
real follow-up if it keeps happening outside this session's flaky-background-process situation.

**Validity gate redesigned around the shot, not the whole clip.** A real ~30s attempt with solid
dead time before/after the actual shot got rejected: `checkAttemptValidity` measured detection
rate across the ENTIRE clip and rejected anything under 50%, with no way to tell "dead time
around a real shot" from "no real shot at all." Redesigned in `pipeline/src/validity.ts`: find
the longest contiguous run of detected frames (tolerating brief gaps - motion blur, a half-second
occlusion - so one real shot doesn't get split into two too-short segments), then run the
existing wrist-travel check against THAT segment only, not every detected frame in the clip. The
old `low_detection_rate` failure is renamed `no_contiguous_segment` (nothing outside this file
keyed off the literal string).

**What this means for you**

1. **This exposed a real, more severe version of #41 than STATE.md described.** The old coarse
   threshold was, by coincidence, also acting as a backstop that kept `free-throw-right2`
   (detection ~49%, just under the old cutoff) from ever reaching phase detection. Confirmed
   directly by running `analyzeAttempt` on it: it's a genuine, clean shot in the first 2.94s
   (wrist-travel fraction 0.83, monotonic setup->release rise) - so the validity gate is now
   correctly passing it - but #41's bug means **every single one of the 6 contract metrics**
   comes back out-of-band, not just the elbow angle STATE.md's summary mentioned. That's what a
   real user hits on an equivalent clip today. Worth prioritizing #41 higher now that it's not
   silently masked - `pipeline/test/analyzeAttempt.test.ts`'s updated test documents this exactly
   (asserts all 6 metrics out-of-band, so a future #41 fix will fail it loudly and need updating,
   which is the point).
2. Both workers keep getting killed by something outside this Claude session's control mid-testing
   (7th+ occurrence this week) - if you're seeing a submitted attempt stuck in "processing"
   forever, check `ps aux | grep -E "mocapWorker|coachWorker"` before assuming it's a code bug.
3. Video trimming (cutting dead time out of the clip before/during extraction, to cut processing
   time on long clips) was raised alongside the validity-gate ask and explicitly deferred - real
   idea, genuinely separate scope (needs a way to find the relevant window before extracting,
   which is its own two-pass design), not started.

## 2026-08-07 — Richard (backend performance pass: attempt extraction moved off the browser
harness, ~6.7x faster, plus a real race found and fixed along the way)

**TL;DR:** Upload-to-feedback latency was flagged as unacceptable. Measured first rather than
guessing: the browser-based per-frame-seeking extraction `mocapWorker.ts` used was overwhelmingly
the dominant cost (20-35s of it), and the Python extractor already built for reference clips
(`extractor/`, never wired into the live attempt path) was sitting right there. Swapped it in,
measured 6.7x faster on real clips against the real project, and - the more important finding -
confirmed this closes a live correctness bug: references were already being measured with Python
while attempts were measured with the browser, two different instruments grading the same
comparison. Two smaller wins landed alongside it once real concurrent runs (not just mocked unit
tests) were exercised.

**What changed**

- New `scripts/pythonExtraction.ts` (mirrors `browserExtraction.ts`'s own factoring) wraps
  `extractor/extract_poses.py`. `workers/src/mocapWorker.ts` and `scripts/analyzeAttempt.ts` now
  use it instead of Playwright/`extract.html`; `workers/` drops its Playwright dependency
  entirely. `scripts/ingestReferences.ts` was already on Python - it now imports the shared
  helper instead of carrying its own inline copy.
- Measured, not assumed: extracted all 8 real clips in `scripts/downloads/` with both extractors
  and diffed the resulting `ContractMetrics` as a fraction of each metric's tolerance-band width.
  Several clips showed differences exceeding a full band width (one flipped `side` outright, one
  detected 70/144 frames via browser vs 144/144 via Python on the identical file) - not two valid
  readings disagreeing slightly, a real accuracy gap on top of the speed one. Full numbers and
  reasoning: `docs/decisions/0012-attempt-extraction-uses-python.md`.
- **Found a real bug while verifying end to end, not in a mock:** parallelized
  `renderKeyFrameStills.ts`'s four still-renders (`Promise.all`, was sequential) as a secondary
  win, then hit a real, intermittent `ENOENT` on a real run. Root cause: `Promise.all` fails fast
  on the first rejection without waiting for sibling in-flight work, so a failing phase could let
  the caller's own cleanup (which deletes the shared source video) run while other phases were
  still mid-render. Fixed at the root, not the symptom: `renderAnnotatedFrame.ts`'s intermediate
  temp filename is now a random UUID (collision-proof by construction), and the render loop uses
  `Promise.allSettled` so one phase failing can't race the others - consistent with this
  function's existing "skip one bad phase, don't fail the whole clip" philosophy. Verified with 4
  consecutive clean real end-to-end runs after the fix, where the same sequence had failed
  roughly 1-in-2 before it.
- `workers/src/coachWorker.ts` starts its (stateless-by-design) video re-download concurrently
  with the Claude call instead of after it - they're independent until rendering actually needs
  both. A `.then`/no-op-`.catch` pair tracks the resolved temp path as soon as it's ready so a
  Claude failure can't orphan a download finishing in the background afterward.
- Every change verified against the real, live project (not just mocked tests) - real uploads,
  real Supabase writes, real Claude calls, cleaned up after each run. `npm test` green across all
  6 real workspaces (195 tests) plus 4 repeated real end-to-end passes.

**What this means for you**

1. **A full attempt now takes ~23-25s end to end** (was substantially more - the browser
   extraction step alone took 20-35s, before anything else). Try it yourself:
   `npx tsx analyzeAttempt.ts <label> --dry-run` from `scripts/`, or a real upload through the app.
2. **`extractReferencePoses.ts` (legacy) and `devtools/review`'s live-run path are still on the
   browser harness** - deliberately not touched this pass (the first is already being retired,
   the second's SSE-streaming server code deserves its own focused look). Not silently
   inconsistent - flagged in STATE.md.
3. **The Claude call itself (~13-15s) is now the biggest remaining chunk.** Didn't touch it -
   model/prompt changes are a coaching-quality decision, not an infra one, and deserve their own
   explicit call rather than riding in on a performance pass. Worth knowing if more speed is
   wanted next.
4. If you're adding a `rebuildReferenceBand`/`pythonExtraction` caller: `extractLandmarksPython`
   is synchronous (`spawnSync`, matching the pattern `ingestReferences.ts` already established) -
   fine for a single-job-at-a-time worker, worth knowing if that assumption ever changes.

## 2026-08-06 — Richard (first real phone testing session: 3 real bugs found and fixed getting
Expo Go working, then a light-theme + attempt-history UI pass on direct feedback)

**TL;DR:** This was the app's first-ever test on a physical device, and it surfaced three real,
non-obvious bugs that no amount of `expo start --web`/headless testing had caught. Once the loop
actually worked end to end on a phone, direct UI feedback drove a light-theme pivot (away from
the dark "Film Room" design), a restructured attempt-history list, and honest error copy.

**Getting Expo Go working at all, in order of discovery:**
1. **SDK mismatch.** The project was on Expo SDK 57; the Expo Go app on the App Store only
   supports SDK 54 (a real version wall - reinstalling Expo Go doesn't fix it, there's no newer
   build available yet). Downgraded `app/`'s `expo`/`expo-*`/`react-native` versions to their
   SDK-54-compatible set via `npx expo install --fix`.
2. **Wrong project root.** Even after the downgrade, Expo Go kept reporting SDK 57 - `npm run
   start --workspace app` doesn't `cd` into `app/` at the OS process level, so Expo's CLI resolved
   `expo` from a stale copy hoisted at the repo root instead of `app/node_modules`. Fix: always
   run `expo start` from an actual `cd app` in your own terminal, not via the npm workspace
   script.
3. **Stale lockfile duplicating react-native.** `package-lock.json` kept re-pinning the old SDK-57
   `react-native`/`expo` at the repo root alongside the correct nested SDK-54 copies even after
   `node_modules` was wiped - Metro then mixed a source file from the stale copy with the codegen
   tool from the correct one, crashing the bundle (`Unable to determine event arguments for
   "onModeChange"`). Fixed by deleting both `node_modules` *and* `package-lock.json` and
   reinstalling from scratch - `expo-doctor` went from 3 failing checks to 18/18 passing.
4. **`expo-file-system`'s upload API doesn't exist at SDK 54** (`File.upload()`/`UploadTask` was
   added in a later release than this project is now pinned to). `lib/upload.ts` used to pass the
   `File` instance directly as a fetch body since it declares `implements Blob` - confirmed live
   that this silently uploads ZERO bytes on this RN version (PUT still returns 200, but the
   Storage object is 0 bytes) - `ffprobe` then fails downstream with no streams found. Fixed by
   reading real bytes via `file.arrayBuffer()` and wrapping them in a genuine `new Blob(...)`,
   which RN's fetch does recognize. Real cost: back to holding the whole clip in JS memory before
   upload starts (no way around that without the missing native API), and no more byte-level
   upload progress (fetch has no progress event).
5. **`submitAttempt`'s body-less POST** got `Content-Type: application/json` set unconditionally
   by the shared `request()` helper in `lib/api.ts`, and Fastify rejects that combination outright
   (`FST_ERR_CTP_EMPTY_JSON_BODY`) before the route - which never reads a body for this call -
   ever runs. Fixed: only set the header when `init.body` is actually present.

**UI pass, on direct feedback after the first successful attempt:**
- **Light theme.** `app/theme.ts`'s dark "Film Room" palette (documented in
  `shazam-planning/docs/ui-design.md`) is now light - a deliberate pivot, not drift, so it's
  called out explicitly rather than silently diverging from that doc. Token *names* kept stable
  (every screen already imports by name), only values changed, except `telestrator` (the yellow
  accent) - left unchanged on purpose, since that exact color is burned into the server-rendered
  skeleton overlay stills too and would desync from the UI otherwise.
- **Found while flipping the palette:** four places (`session.tsx`'s active filter chip,
  `index.tsx`'s "Send to coach" button, `AttemptComparisonCard`'s ribbon, `SkillPicker`'s active
  option) rendered light-on-yellow or yellow-on-white text that only had contrast by coincidence
  in the old dark theme (`court` used to be dark, worked as inverted text; `chalk` used to be
  light). All four fixed to use `chalk` (now the dark token) instead.
- **Attempt history was "way too long to scroll".** Every previous attempt rendered at full detail
  (all phases, stills, metrics, drills) in one long list. New `AttemptSummaryRow` component shows
  just a collapsed row (date, setup-phase YOU/COACH stills, 2-line feedback); tapping opens the
  existing full `AttemptComparisonCard` in a modal. That card itself needed zero changes.
- **Processing loading bar already existed and was already correct** (`ProcessingBar.tsx` - real
  staged progress off `video_clips.processing_status`, not a fake percent bar, matching
  `ui-design.md`'s own rule). What looked like a missing feature was actually it correctly
  rendering the ffprobe failure above. The one real gap: `errorMessageFrom` surfaced *any* error's
  raw `.message`, including a caught exception's stack-trace-like text (confirmed live: the user
  saw the literal `ffprobe` command line). Now it only trusts `.message` for `status: 'invalid'`
  (the pipeline's own crafted, user-facing validity messages) - `status: 'error'` always gets a
  generic, actionable fallback instead.
- Skill-picker discoverability was raised, then explicitly deferred by the user - not touched.

**What this means for you**

1. **To run Expo Go against this app, `cd app` first, then `npx expo start --clear`** - never
   `npm run start --workspace app` from the repo root, for the reason above. If you ever see
   "Project is incompatible with this version of Expo Go" again, check `app/package.json`'s
   `expo` version against whatever Expo Go's error message says it supports before assuming
   anything else is wrong.
2. If Metro ever throws a codegen/native-component parse error after a dependency change, suspect
   a stale root-hoisted duplicate before anything else - `npx expo-doctor` catches it directly
   ("Check that no duplicate dependencies are installed").
3. `app/lib/upload.ts` no longer streams from disk - large clips are held in memory during
   upload, and there's no upload progress bar anymore (start/done only). Fine at today's clip
   lengths; revisit if clips get meaningfully longer or upload memory becomes a real problem.
4. `shazam-planning/docs/ui-design.md` is now stale (still describes the dark theme) and was left
   that way on purpose - it's the other repo's historical planning record, not live source of
   truth here.

## 2026-08-05 — Richard (fifth session, fixed 2 bugs from Travis's review)

**TL;DR:** Travis's Claude reviewed the last pull and flagged two things for me. Both were real.
Fixed both, verified each by actually reproducing the failure first, not just reading the code
and trusting the diagnosis.

**Bug 1: `workers` was 7/15 red on a fresh clone.** `mocapWorker.ts`/`coachWorker.ts`'s exported
job processors (`processExtractJob`/`processEvaluateJob` - the actual unit-tested surface, per
their own doc comments) write into `TMP_DIR` before ever calling anything that creates it.
`mkdirSync(TMP_DIR)` only lived in `main()`, so on a machine where a worker had never been
started for real, the tests hit `ENOENT`. Reproduced by moving `scripts/downloads/_worker_tmp`
out of the way (7/15 red, exact ENOENT), fixed by making each processor function create the
directory itself (`recursive: true`, so it's a cheap no-op otherwise), reproduced again to
confirm 15/15 green. Removed the now-redundant `mkdirSync` from both `main()`s.

**Bug 2: the reference-band rebuild had a real gap, not related to bug 1.** Caught up on
Travis's earlier pull last session and found `rebuildReferenceBand` only filtered contributing
clips by `source`, not by laterality confidence - the confidence check `extractReferencePoses.ts`
(legacy) had never made it into the new `ingestReferences.ts`/`rebuildReferenceBand` path. Fixed
in `reference-bands/src/rebuildBand.ts`: it now re-derives each extraction's confidence from its
own stored `landmarks` and excludes an ambiguous one, so every caller gets this for free instead
of each ingest script needing to remember to check `analyzeReferenceClip`'s `lateralityConfident`
field itself. 2 new tests in `reference-bands/test/rebuildBand.test.ts` (hand-built synthetic
landmarks for a clearly-confident vs. a deliberately-ambiguous clip, ~0.07% margin, well under
the 1% bar) prove it actually excludes the right one, not just that the count changed.

**Then pulled and had to reconcile with real conflicts, not just a fast-forward.** Travis's
Claude had already fixed a THIRD bug independently (issue #42: `LateralityResult`'s margin used
`Infinity`/`-Infinity`/`0` sentinels that `JSON.stringify` silently turns into `null`, inverting
"maximally confident" into "not confident at all" for anything reading it back over JSON/SSE -
now a discriminated union on `basis`, see his entry below). That broke `scripts/rebuildBand.ts`
(new from his pull, didn't pass `laterality` into my now-required option) and my own
`ingestReferences.ts` log line (`lateralityMarginRatio` renamed to `lateralityMargin`) - both
fixed, both re-typechecked clean. `STATE.md` had a real merge conflict (both of us rewrote it);
resolved by hand rather than picking a side.

**What this means for you**

1. **Both bugs are fixed and verified, not just patched-and-hoped.** Full suite green across all
   6 real workspaces (135/18/13/7/7/15 = 195 tests), everything typechecks except the
   pre-existing `api/test/attempts.test.ts` gap (unrelated, noted in STATE.md, not touched).
2. **If you're about to write a new caller of `rebuildReferenceBand`, `laterality` is now a
   required option** - same reasoning as `tolerances` already being required: this package
   composes `pipeline` and never reads config from disk itself.
3. **The live band still needs a rerun** (`npm run rebuild-band --workspace scripts`) to actually
   pick up both the confidence fix and #42's serialization fix - nothing auto-reruns it.

## 2026-08-05 — Travis (laterality margin serialization fix #42; side-by-side Compare tab;
`rebuild-band`; two real attempts uploaded)

**TL;DR:** Uploaded the two clips from `scripts/downloads/` as real attempts, built a side-by-side
Compare view to look at them, and that surfaced a laterality bug where a value meaning "maximally
confident" arrived at every API consumer meaning the opposite. Fixed with a discriminated union
(#42, closed). Also added `rebuild-band`, a command the docs already referenced but which did not
exist.

**#42 — `Infinity` does not survive JSON.** `resolveLaterality` encoded "only one limb was
tracked, so there is no competing candidate and the pick is maximally confident" as
`marginRatio: Infinity`, and "this limb was never tracked" as `-Infinity`. JSON has no
representation for either, so `JSON.stringify` silently substitutes `null` — and
`null >= CONFIDENCE_MARGIN_RATIO` is `false`. The live object said *most* confident, every API and
SSE consumer read *least* confident. Now a discriminated union (`LateralityMargin`) where
`marginRatio` exists **only** in the `both_limbs` case; reading it without narrowing on `basis` is
a compile error. `leftSignal`/`rightSignal` are `number | null` for the same reason. Behaviour is
unchanged — same threshold, same tie-break. Note the original issue text said the bad value was
stored in `pose_extractions`; it is not, no margin is persisted at all. The boundary is the API
response. Corrected on the issue.

**Compare tab.** `devtools/review` gained a fourth tab: attempt and reference side by side, each
with its skeleton overlay, on one shared scrub track. The scrub is **phase-locked, not
frame-locked** — the slider is normalised progress through the motion and each clip maps it to its
own frame index by interpolating between its own phase frames, so both sides show the same instant
of the shot despite different length, fps and tempo. On the two real clips that is frame 83 vs
frame 141 at release. Needed no server changes.

**`npm run rebuild-band --workspace scripts [skill]`** — new. `ingest-references` returns early on
an empty inbox, so it could not re-derive a band after a formula or `metricTolerances` change,
which is the only time you want to. The operational follow-up recorded in STATE.md named that
command; it would have silently no-opped.

**Two attempts uploaded** from `scripts/downloads/` (IMG_0073, IMG_0076) through the live-run path,
real Claude calls, persisted. Both score poorly, and the reason is worth knowing before anyone
reads meaning into it: they are **light indoor form reps** — flicking the ball a couple of feet,
no hoop — while the band is built from full gym free throws. `releaseElbowExtension` reads 101.66
against a band of `[146, 162]` because he genuinely does not extend, not because anything
mismeasured. That is a real domain mismatch, and `content/skills.json`'s own drill catalog
prescribes exactly this kind of footage ("Wall form shooting", "Chair shooting"), so it will recur.
Not filed yet — flagging rather than deciding.

**What this means for you**

- **`workers`' test suite is red on a fresh clone, and it points at a real bug in your area.**
  7 of 15 fail with `ENOENT ... scripts/downloads/_worker_tmp/clip-1.mov`. Cause:
  `mocapWorker.ts:86` and `coachWorker.ts:125` write into `TMP_DIR` from inside the exported job
  processors, but the `fs.mkdirSync(TMP_DIR, ...)` is at line 147/150 — in worker startup, which
  runs first in production and masks it. So the job processors are not self-sufficient, and
  anything that cleans that directory while a worker is running breaks every job. Pre-existing,
  unrelated to your queue-read fix, and I did not touch it — it is yours.
- **`LateralityResult` changed shape.** `marginRatio` is gone from the type unless you narrow on
  `basis`, and `leftSignal`/`rightSignal` are nullable. If you have anything reading them it will
  not compile; use `describeMargin()` for display. The compiler will point at every site.
- `ReferenceClipAnalysis.lateralityMarginRatio` → `lateralityMargin: LateralityMargin`.
- `dist/` is now gitignored — `npm run build --workspace pipeline` was leaving untracked output.
