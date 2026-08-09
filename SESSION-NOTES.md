# Session notes

Newest first. One entry per work session. Written for each other, not for Claude.
Plain language. If you use a term, use the real name of the thing.

Keep entries short enough to read in under a minute. If an entry needs more than that,
the detail belongs in `docs/` and the entry should link to it.

**The section that matters most is "What this means for you."** Everything else can be
reconstructed from `git log`. That part cannot.

For "what is true right now" rather than "what changed", read `STATE.md` instead.

<!-- PREPEND NEW ENTRIES DIRECTLY BELOW THIS LINE -->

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

## 2026-08-03/04 — Travis (debugger overlay fix; two pipeline bugs found and filed; band-width
fix implemented and merged)

**TL;DR:** The debugger was hiding half the skeleton — fixed. Chasing *why* turned up two real
pipeline bugs (#40, #41) and a third, structural one in how the reference band is built. The band
fix is now implemented and merged (commits `9d48c50`, `0b2dfb0`, `d6fee7a`, `ee85800`) — see
"Band width" below, updated from this entry's original "specced, not built."

**The overlay bug.** `devtools/review`'s skeleton overlay only ever drew one arm on side-view
clips. The root cause was not the pose model: the renderer skipped any landmark with
`visibility < 0.5`, having copied that threshold from `pipeline/src/metrics.ts`. But MediaPipe's
`visibility` scores "is this joint unoccluded in the image", not "is this estimate any good". On
a side view the far arm is occluded for the whole clip — on `real-clip-free-throw-right` the left
elbow averages **0.16 and never once clears 0.5** — while the model keeps emitting stable
coordinates for it (left/right upper-arm lengths agree within ~7%). Both far-arm edges need
landmark 13, so the entire arm vanished. Now everything draws, with low-confidence joints dashed
and dimmed, plus a checkbox to reproduce the old gated view.

**Two bugs found while measuring, both filed:**

- **#41 — phase detection.** `real-clip-free-throw-right2` returns `setup === dip` (both frame
  25), which is structurally impossible, and reads the setup elbow at **158.6°** — a nearly
  straight arm. Its real setup is around frames 39-45 at ~74-88°. This single clip is the
  dominant cause of the band's `elbowAngle` width: SD 33 across three side-view clips, ~10
  without it. Deterministic, reproduces offline from the fixture already in the repo.
- **#40 — camera angle is measured, stored, then ignored.** `canonical_yaw_degrees` is computed
  on every extraction and consulted by nothing. Canonicalization rotates clips into a shared
  frame but cannot fix per-view depth noise — its own docstring says so. Scoring the back-view
  fixture against a side-view band puts `elbowFlare` out by **9.4× the band width**. Confounded
  by different shooters, so the issue proposes one Flow clip pair (same prompt, two angles) to
  settle it before any code.

**Band width — implemented.** The old `aggregateToleranceBand` used raw `[min, max]`, an extremum
statistic: it collapsed to zero width at one clip and widened without limit as clips were added,
so there was no n at which it was calibrated. Now each metric's band is
`mean ± clamp(K × sampleSD, tolerance, ceiling)` (`K = 1.0`), clamped to a physical range, with
`tolerance`/`ceiling` declared per metric in `content/skills.json`'s new `metricTolerances` block
(`pipeline/` still never reads config from disk — it's a required parameter). Bands now also carry
an informational `'ok'`/`'low'` `confidence` (low when clips disagree past `ceiling`, or fewer
than 3 contribute), surfaced in `devtools/review`'s diff card. `buildToleranceProfile` and
`rebuildReferenceBand` both gained the required tolerances parameter as part of this — see "What
this means for you" below. On the three real side-view fixtures, 1 of 6 metrics (`elbowAngle`)
reads `'low'`, entirely because of #41 below (still open, not fixed by this). Design, plan, and
full docs: `docs/superpowers/specs/2026-08-03-tolerance-band-design.md`,
`docs/superpowers/plans/2026-08-04-tolerance-band-width.md`, `docs/PIPELINE.md` §7.

**Also:** `docs/PIPELINE.md` §0.2 was stale — it pointed at `pipeline/src/shootingSide.ts`, a file
that no longer exists, and claimed only coaching assets were data. Laterality has lived in
`content/skills.json` since `pickShootingSide` was retired. Replaced with a table of which
declarations are data and which are still TypeScript.

**What this means for you**

- **`drawSkeleton` is now both of ours.** I moved the confidence rendering *into* the shared
  function you extracted rather than leaving it inline in the scrub player. Your `emphasizeSide`
  muting is preserved and the two compose (colour = chosen side, dashed = low confidence). Side
  effect you may not want: your static stills now get dashed low-confidence limbs too. Say so and
  I'll gate it to the scrub player.
- **#41 is in shared pipeline code and is not cosmetic.** If you go near `keyEvents.ts`, that's
  the bug, and it has a fixture that reproduces it without a network.
- **The signature change happened.** `buildToleranceProfile` and `rebuildReferenceBand` both now
  take a required tolerances parameter (`9d48c50`). If anything of yours calls either, it will not
  compile until you pass one — `content/skills.json`'s `metricTolerances` is where it comes from.
- A `git stash pop` left conflict markers in `STATE.md` and `app.js`; both resolved by merging
  rather than picking a side. **Warning:** a second pop also duplicated a constant block in
  `app.js` with *no* conflict marker — a syntax error `checkState` cannot see, since it only
  greps for `<<<<<<<`. `node --check devtools/review/public/app.js` catches it; worth running
  after any merge that touches `devtools/review/public/`.

## 2026-08-02 — Richard (fifth session, frontend app + api/workers, verified live; same-day
follow-up: gallery-pick + devtools/review rebuilt into a stage-by-stage debugger)

**TL;DR:** There's a real Expo app now, a real API/worker pair to run it against, and — as of
this same session — a real, live-verified record→upload→process loop, not a mock and not just a
dry run. Uploaded an actual clip through a signed URL, both workers picked it up off pgmq,
extraction + a real Claude call ran for real, `GET /v1/attempts/:id` came back `complete` with
real diffs/coachOutput/stillUrls, and the app rendered it correctly in-browser as the featured
"JUST FINISHED" card. Also: this project's migrations went through the Supabase CLI for the
first time ever (previously always pasted into Studio by hand), and a test-and-improve pass on
the new code caught and fixed 3 real bugs before anyone hit them.

**Same-day follow-up:** closed the app's gallery-pick gap, and rebuilt `devtools/review` from a
read-only stills-and-metrics viewer into a real stage-by-stage pipeline debugger — the ask was
"help us debug everything start to end in the processing pipeline, visually, and let us upload a
clip on the spot and watch it move through the pipeline step by step." Both Reference clips and
Attempts tabs now show a full stage flowchart (extraction → canonicalize → laterality → validity
→ features → phases → metrics → diff → feedback → rendering) instead of a flat stills+table view,
and a new Live run tab uploads a clip and streams that same flowchart live over SSE as the real
pipeline runs, persisting the result as a real attempt.

**Getting the last mile working, since it wasn't straightforward:**
- pgmq is NOT the generic "enable an extension, add it to Exposed schemas" pattern I originally
  wrote into `0006`'s header — that was wrong, assumed from generic custom-schema docs. Queues is
  its own managed integration: Dashboard → Integrations → Queues Postgres Module to enable it,
  then Queues → Settings → "Expose Queues via PostgREST" specifically. Corrected in `0006`'s
  header before it could mislead anyone else.
- The direct DB connection string (`db.<ref>.supabase.co`) is IPv6-only and didn't resolve on
  this network — needed the **Session pooler** connection string instead (Transaction pooler
  doesn't support the prepared statements `db push` needs).
- This project had never used the Supabase CLI before, so `0001`-`0004` had no migration-history
  record even though they were already live. `db push --include-all` replayed them; `0004`
  failed (`create policy ... already exists`) because it isn't idempotent for its own new
  policies, only for `0002`'s old ones (a real gap — every other migration follows the `drop
  policy if exists` pattern, `0004` only half does). Used `supabase migration repair --status
  applied 0004` rather than edit an applied migration or risk a partial re-run — its actual
  policies were already correct and untouched (Postgres rolled back the failed transaction
  cleanly). `0005`/`0006` then applied cleanly.

**What changed**

- New workspaces: `api/` (Fastify, no auth, composes `SupabaseStore`/`QueueStore`), `workers/`
  (`mocapWorker.ts` + `coachWorker.ts`, pgmq-backed poll loops), `app/` (Expo, talks only to
  `api/`, never touches Supabase directly). Three deliberate interim substitutions — no auth,
  Playwright not the Python extractor, polling not Realtime — recorded in new
  `docs/decisions/0010-api-workers-interim-scope.md`, not silently decided.
- New migrations (**not yet applied — see "What this means for you"**): `0005_attempt_processing_status.sql`
  (adds `video_clips.processing_status`/`processing_error` — the single thing `api/` polls,
  replacing "infer status by checking whether extraction/evaluation rows exist yet") and
  `0006_queues.sql` (pgmq `extract_jobs`/`evaluate_jobs` — needs a dashboard step first, see its
  header).
- Refactored `scripts/browserExtraction.ts` out of `analyzeAttempt.ts`/`extractReferencePoses.ts`
  (previously near-duplicated between them) so `mocapWorker.ts` is a third clean caller instead
  of a third copy. Re-verified both existing scripts still work with a real extraction run after
  the refactor, not just typecheck.
- Found and fixed a real data gap while verifying in-browser: the reference band's "primary"
  clip (the one shown as the comparison video) had no rendered stills — its extraction had been
  re-run (laterality/excursion signal change) since `render-frames` last ran. Re-ran it; fixed.
- `app/` ports the old hackathon app's genuinely good pieces (theme tokens, the per-phase
  key-frame-stills pattern, `MetricRow`'s color-coded delta, the native-streaming upload
  approach) into one `AttemptComparisonCard` component (`size: 'compact' | 'featured'`) instead
  of the old app's three independent, never-converged versions of "show an attempt."
- Gallery-pick fallback is now built (`expo-image-picker`, "Library" button next to record on
  `app/app/index.tsx`'s camera stage — feeds the same `preview` stage a recording does). The Record
  screen itself got its first real visual check this session (Chrome, headless — camera permission
  can't actually be granted there, but that's itself a useful check: the permission-denied banner,
  layout, and button wiring all rendered correctly under exactly the code path a user who declines
  camera access on their phone would hit). Never verified against a real camera/device.
- Still cut, and now a real distinct follow-up rather than a vague gap: the old app's live
  scrubbable skeleton-overlay video player. Needs raw per-frame landmarks in the API response
  (today's endpoints deliberately don't send them, to keep list-response payloads small) plus a
  new RN canvas/SVG overlay synced to `expo-video` playback — real backend + frontend work.
- **`devtools/review` rebuilt into a stage-by-stage debugger.** New `devtools/review/stages.ts`
  exports `runStages(frames, opts, onStage?)`, which calls the exact same pipeline functions
  `analyzeAttempt.ts` already calls (`canonicalizeFrames` → `resolveLaterality` →
  `checkAttemptValidity` → ... → `alignAndDiff`), just capturing every intermediate value instead
  of only pass/fail — one function serves both a synchronous "re-derive every stage from stored
  `pose_extractions.landmarks`" path (new `GET /api/reference-clips/:id/stages` and
  `GET /api/attempts/:id/stages`) and a live SSE-streamed path (new `POST /api/live-run`). Chose
  to run the live path fully in-process in `devtools/review/server.ts` rather than reuse the real
  `api/`+`workers/` queue — the queue only ever exposes coarse `pending/processing/analyzing/
  complete`, not per-stage granularity, and this keeps every bit of devtool-only instrumentation
  out of production worker code. A live-run persists exactly like a real attempt (same
  `createVideoClip`/`createPoseExtraction`/`createAttemptEvaluation`/`renderKeyFrameStills` calls
  `mocapWorker.ts`/`coachWorker.ts` make) so it shows up afterward in the ordinary Attempts list.
- New frontend pieces in `public/app.js` (still plain vanilla JS, no framework/build step): a
  stage-card flowchart component reused across all three tabs; a `<video>`+`<canvas>`
  frame-by-frame scrub player (ports `scripts/extract.html`'s own `POSE_CONNECTIONS`/palette
  constants directly, rather than re-deriving the skeleton topology) — the literal "frame by
  frame" view, now genuinely scrubbable across every extracted frame, not just 4 fixed stills; a
  plain-canvas feature time-series chart (elbowAngle/kneeAngle/wristYImage over the whole clip,
  phase frame indices marked) that didn't exist in any form before. Reference clips tab converted
  from a flat card grid to the same list+detail split Attempts already used.
- Real bug caught during verification, not left in: the live-run flow's own extraction session
  was first pointed at `devtools/review`'s own server port, which only serves that tool's
  `public/` directory — `scripts/extract.html` and the MediaPipe WASM/model assets live under the
  repo root, so the extraction page never loaded (`page.waitForFunction` timeout). Fixed by
  starting a dedicated repo-root static server (`scripts/staticServer.ts`, same one
  `mocapWorker.ts` uses) on its own port, serving both `extract.html` and the live-uploaded temp
  video same-origin — also sidesteps a real cross-origin canvas-tainting risk for the pixel reads
  MediaPipe's WASM delegate does. Also fixed: the "View in Attempts tab" link after a live run set
  `state.selectedAttemptId` before refreshing the list, which made the list's own "auto-select if
  nothing's selected" guard silently skip selecting the just-created attempt — fixed by explicitly
  calling `selectAttempt` after the list refresh instead of relying on that default.
- **Follow-up code-review pass, right after the first commit+push, on explicit instruction to keep
  this codebase production-quality as it grows.** Found and fixed real issues, not cosmetic ones:
  `runStages` used to return only `StageResult[]` (`data: unknown`), so `handleLiveRun` re-extracted
  typed values back out via `stages.find(...).data as {...}` four separate times — a rename inside
  `stages.ts` could silently desync from these casts with no type error. `runStages` now also
  returns a typed `RunStagesResult` (`side`/`fps`/`phases`/`metrics`/`diffs`, each populated exactly
  when the corresponding stage succeeded) that `handleLiveRun` reads directly, casts gone. Also:
  the live-run route accepted any extension (production's own `POST /v1/attempts` allowlists
  `mov`/`mp4`/`m4v` - this didn't); a missing reference band was only discovered AFTER a full
  15-30s extraction had already run and a `pose_extractions` row was already persisted, instead of
  failing fast; the raw upload body had no size cap; and a rejected-before-SSE-even-started
  response (the new extension check) would have been silently misread as an empty SSE stream by
  the frontend's own reader loop, since it never checked `res.ok` first - all fixed. On the
  frontend: every `getJson`-calling loader (both list tabs, live-run's own fetch+stream loop, even
  `loadSkills` itself) was unguarded - a network blip left "Loading…" on screen forever with the
  Live-run button stuck disabled and no way to tell anything had failed; all now show a real error
  and recover. Also fixed a `URL.createObjectURL` leak (never revoked across repeated live-runs in
  one session) and deduplicated the live-run-button-enabled check that existed in two places.
- **Follow-up: every stage card now shows a visual, not just metadata** (the ask was "a screenshot
  of what the data looks like at that stage"), for both Reference clips and Attempts.
  Canonicalization gets a small yaw compass (no image-space analog exists for a world-landmark
  rotation); laterality gets the representative frame with the chosen side's arm chain highlighted
  and everything else muted; validity/laterality-confidence/release-is-raise/phases/metrics/diff
  all get real skeleton-overlaid stills captured client-side from the clip's own video (`grabStill`
  in `app.js`), reusing the same `POSE_CONNECTIONS`/palette-drawing code the scrub player uses.
- **Found and fixed a real, non-obvious video-capture reliability bug while verifying the above.**
  Seeking an already-loaded `<video>` to an arbitrary timestamp doesn't mean the frame is ready
  the moment `currentTime` updates - the browser decodes forward from the nearest earlier keyframe
  first, which can take anywhere from under 100ms to tens of seconds depending on the seek
  distance. A fixed delay after `seeked` (what this used to do) is a guess that's wrong under
  load. Fixed by waiting on `requestVideoFrameCallback` until its `metadata.mediaTime` actually
  confirms the target frame decoded, instead of assuming enough time has passed. Also removed a
  "priming seek" that used to run before the first real capture - it made that first real capture
  a *backward* seek, and a backward seek right after a forward one stalls Chromium's decoder badly.
  Every real capture is now a single clean forward seek.

**What this means for you**

1. **The full loop is live and working now** — `scripts/.env` has a working `SUPABASE_DB_URL`
   (Session pooler, real password) if you need to run `supabase db push`/`migration list` again.
   All 6 migrations show as applied: `supabase migration list --db-url "$SUPABASE_DB_URL"`.
2. **Both workers need to be running for a submitted attempt to ever reach `complete`**:
   `npm run mocap-worker --workspace workers` / `npm run coach-worker --workspace workers`.
3. 3 real bugs found and fixed this session by actually exercising the new code, not just
   typechecking — see commits `652cbcc`/`63ab4dd`: a history-list bug that silently nulled out
   every attempt but the newest, a worker that could leave an attempt stuck in `'analyzing'`
   forever with no error surfaced, and both workers' `main()` running unconditionally on import
   (would break any future test or reuse). Also fixed: every attempt video was stored as `.mp4`
   regardless of its real format (expo-camera writes `.mov` on iOS).
4. `0004_storage_access_scoping.sql`'s policies aren't idempotent for themselves (see above) —
   noted in STATE.md as a small real follow-up, not fixed this session (didn't want to edit an
   applied migration under time pressure; a new small migration adding the missing `drop policy
   if exists` guards would let `db push` replay cleanly without `migration repair` next time).
5. Installed two Supabase skills (`npx skills add supabase/agent-skills`, now in
   `.claude/skills/`) - worth using next time anything Supabase-related comes up; caught my own
   wrong pgmq guidance this session before it went further.
6. **`devtools/review` now needs Playwright's Chromium and `scripts`' MediaPipe assets available**
   (it didn't before - it was read-only). `npm install` at repo root already pulls these in since
   `workers`/`scripts` already depend on them; nothing extra to set up. The server opens one
   shared Chromium tab lazily on the first Live-run upload and keeps it open for the process's
   lifetime (same pattern as `mocapWorker.ts`) - don't be surprised to see a Chromium process
   alongside `tsx server.ts` once you've used Live run once.
7. A clip's detection rate can vary a lot clip-to-clip and that's real, not a devtool bug -
   confirmed by re-deriving one specific reference clip's stored landmarks (70/144 detected) and
   independently live-uploading the exact same source file (also 70/144, identical yaw) - the two
   paths agree exactly. Some of the existing reference clips have a materially worse detection
   rate than others; the new stage-by-stage view surfaces this for the first time (the old tool
   never showed a detection rate at all), worth a look before trusting any clip's tolerance-band
   contribution too much.
8. A stage card's still capture can occasionally take a few seconds to appear ("Generating
   preview…" staying up a bit) - that's the `requestVideoFrameCallback` confirmation wait (see
   "What changed" above) doing its job on a clip whose target frame is far from the nearest
   keyframe, not a hang. It's correct, not fast, by design - a slow still beats a silently wrong
   one.

**Still open**

- Multi-sport generalization, `bilateral_symmetric`/`stance_handedness` laterality — unchanged
  from last session.
- The live scrubbable skeleton-overlay video player from the old app — see STATE.md "Not built
  yet" for what it needs. (`devtools/review`'s new frame-by-frame scrub player is a proof of
  concept for the same idea, browser-vanilla-JS rather than React Native - worth looking at before
  building the RN version from scratch.)

## 2026-08-01 — Richard (fourth session, issue #37)

**TL;DR:** Issue #9 fixed basketball's own laterality declaration. This session builds the thing
that stops the NEXT skill from making the same mistake silently: a mirror helper, a
signal-scoring harness, and a test that fails if a skill's declared signal is actually wrong
against real evidence. Proved it works by deliberately breaking basketball's declaration and
watching the guard catch it with the exact numbers from the issue.

**What changed**

- `pipeline/src/mirror.ts` - flips a clip's landmarks left-for-right (swap L/R indices, reflect
  the lateral axis). A right-handed clip's mirror is a left-handed clip by construction, with
  real tracking noise and no manual labelling - this is what makes "known handedness" coverage
  double for free.
- `pipeline/src/lateralityValidation.ts` - scores every candidate signal (`peak_height`,
  `excursion`, `angular_velocity`) against a skill's known-handedness clips and reports
  correctness + worst margin. Run it directly: `npm run laterality-report --workspace scripts`.
- `pipeline/test/lateralityDeclarations.test.ts` - the actual guard. Reads whatever signal
  `content/skills.json` declares, re-derives its correctness from real fixtures (`laterality-
  ground-truth.json`), and fails the suite if it's wrong on any clip or if the evidence fields
  now required in the declaration (`validatedAgainstFixtures`, `worstMarginRatio`) are stale.
- `content/skills.json`'s `laterality` block now cites its evidence instead of just naming a
  signal. Sanity-checked the guard for real: reverted the signal to `peak_height` locally, ran
  the suite, watched it fail with the same 4/8 numbers issue #37 was filed with, reverted back.
- New ADR: `docs/decisions/0009-laterality-signal-validation.md` - includes why the "just combine
  every signal by confidence" idea from the issue doesn't work (the most confident signal on the
  back clip, `angular_velocity`, is also the most wrong one - it isn't measuring anything real on
  a free throw, so combining amplifies it instead of diluting it).
- Installed the `gh` CLI (not yet authenticated - run `gh auth login` when you get a chance).

**What this means for you**

1. **If you're adding a new skill (issue #22), you now need real ground-truth clips before you
   can declare a signal for it** - drop them in `pipeline/test/fixtures/`, add an entry to
   `laterality-ground-truth.json`, run `npm run laterality-report` to see which signal actually
   works, then declare it with the evidence fields filled in. The guard will fail loudly if you
   skip this or declare something the fixtures don't support.
2. **`bilateral_symmetric`/`stance_handedness` are still unimplemented, not just unvalidated** -
   a squat and a golf swing both need laterality models this framework doesn't cover yet. Noted
   in the issue, not solved by this session.
3. Nothing about issue #9's actual fix changed - this session is purely the guard-rail on top of
   it.

## 2026-08-01 — Richard (third session)

**TL;DR:** Fixed a real conceptual bug in laterality detection (issue #9) - switched the signal
from `peak_height` to `excursion` and added a confidence/abstention mechanism so a too-close-to-
call clip gets rejected instead of silently guessing. Re-extracted the reference band with the
fix; all 8 clips now resolve confidently. Also got a working Anthropic key and confirmed real
Claude coaching output is actually good, not just non-crashing.

**What changed**

- `laterality.ts`: signal changed from `peak_height` (final position) to `excursion` (range of
  motion) in the production config (`content/skills.json`). `peak_height` wasn't just noisy, it
  was asking the wrong question - on a free throw the guide hand can legitimately end up higher
  than the shooting hand, so "which hand is highest" picks the wrong arm even with perfect
  tracking. `excursion` asks "which arm actually moved through the shot" instead, and was
  measured correct where `peak_height` wasn't (8/8 vs 4/8 on clips checked).
- `resolveLaterality` now returns `confident`/`marginRatio` - even `excursion` has an honest
  limit (both hands travel together until release, so margins can be as thin as 0.5% on a
  genuinely symmetric two-handed finish). `analyzeAttempt` hard-rejects a low-confidence pick
  (new `ambiguous_laterality` validity failure) rather than confidently diffing against the
  wrong arm; `extractReferencePoses.ts` excludes an unconfident reference clip's metrics from
  the pooled band instead of silently pooling it in.
- Also found and fixed a real bug in the margin math while wiring this in: the ordinary
  occluded-limb case (one side has no tracked signal at all) was being scored as *unconfident*
  instead of maximally confident, since "one side is non-finite" and "both sides are non-finite"
  were treated the same. Fixed - see `laterality.ts`'s `marginRatio`.
- Re-ran `extractReferencePoses.ts` against all 8 seeded clips - every one now resolves
  confidently (previously-unconfirmed left/right split from last session is resolved).
- Got a working `ANTHROPIC_API_KEY`. Ran a real attempt end to end and actually read the coaching
  text this time - it's good: specific, grounded in the measured metrics, and correctly
  identified the biggest actual gap (follow-through hold time) rather than something generic.
- Updated `docs/PIPELINE.md` §4.2, `docs/ARCHITECTURE.md`'s "Known limitation" note, and
  `docs/decisions/0003-laterality-model.md` (added an Update section rather than rewriting
  history) to match.

**What this means for you**

1. **If you're adding new reference clips, check the `lateralityConfident`/`marginRatio` log
   line `extractReferencePoses.ts` now prints per clip.** A clip that gets skipped from the band
   still gets its own `pose_extractions` row (useful history) but won't be silently corrupting
   the tolerance profile.
2. **Real Claude coaching quality is no longer an open question** - it's good. If you want to
   see it yourself: `npx tsx analyzeAttempt.ts <label> --dry-run` from `scripts/`.
3. **`CONFIDENCE_MARGIN_RATIO` (1%) is a starting point, not a validated constant** - calibrated
   against a handful of real clips. If a new clip looks wrongly confident or wrongly abstained,
   that threshold is the first thing to revisit.
4. Multi-sport generalization still hasn't started - same as last session, unchanged by this work.
5. Issue #37 was referenced in the request that drove this session but I can't fetch it (no `gh`
   CLI, private repo, unauthenticated API 404s) - still needs a human to paste its content in.

## 2026-07-31 — Richard (second session)

**TL;DR:** The full attempt loop runs end to end against the live project now - real video,
real extraction, real coaching call (when the key works), real rendered stills, real persisted
row. Built a local UI to look at all of it without an app. One real blocker: the Anthropic key
in `scripts/.env` is dead, so coaching *quality* is still unverified even though the loop's
*plumbing* is proven.

**What changed**

- New `coach/` workspace, ported from the archived build: strict tool-use JSON schema, grounding
  system prompt (now built from `skill.name` instead of hardcoded to basketball - a five-minute
  change worth doing now, not later), deterministic fallback. Retired the thinner duplicate that
  was living in `pipeline/src/coachOutput.ts`.
- `analyzeAttempt.ts` now calls `coach` for real, derives `priorFlaws` from the previous
  evaluation's own coaching text (not just a joint-name guess), and renders each attempt's own
  key-frame stills with the real flaw-callout joint - previously only reference clips got stills
  at all. The render-and-upload loop is shared (`renderKeyFrameStills.ts`) between reference and
  attempt paths now instead of being reference-only.
- Widened the renderer's joint set from 4 to 6 (added shoulder/hip) - `coach`'s `Joint` type
  already declared them, the renderer just hadn't caught up.
- New `devtools/` directory - a standing home for tools like this, not one-off scratch scripts.
  First tool: `devtools/review`, a small dependency-free local server + vanilla-JS page for
  browsing reference clips and attempts against live data - metrics, phases, diffs
  color-coded in/out-of-band, coaching text, rendered stills. Needed three new read-only
  `SupabaseStore` methods (`getVideoClipById`, `getPoseExtractionById`,
  `listAttemptEvaluationsForSkill`, `listSkills`) - nothing else changed there.

**What this means for you**

1. **`ANTHROPIC_API_KEY` needs a real value.** The live run hit a 401 and fell back correctly
   (logged loudly, no crash, persisted fallback output) - which proves the degrade path works,
   but nobody has actually seen real Claude coaching output yet. That was the entire point of
   porting `coach`. If you have a working key, drop it into `scripts/.env` and re-run
   `npx tsx analyzeAttempt.ts <label>` from `scripts/`.
2. **`devtools/review` is genuinely useful for this today, not just in principle.** Run
   `npm run start --workspace devtools-review`, open `http://localhost:4500` - it's already
   showing all 8 reference clips and the one real attempt from this session.
3. **Worth a look, not confirmed as a problem:** the 8 newly-seeded reference clips (mixed
   camera angles, first footage that isn't the original two lab clips) resolve laterality to
   `left` for 3 of 8, `right` for 5 of 8. Plausible (different people, different angles), but I
   only rendered-and-checked this by eye for the original two clips, not these eight.
4. **Multi-sport generalization hasn't started.** `ContractMetrics`, the four phase names
   (`setup`/`dip`/`release`/`followThrough`), and `checkAttemptValidity`'s wrist-raise check are
   all still basketball-specific. Real design work, not a quick pass - flagging so it doesn't
   look forgotten.

**Verified this session**

- A real (non-`--dry-run`) attempt run against the live project: extraction, canonicalization,
  laterality, diff against the 8-clip pooled band, fallback coaching (real Claude call 401'd),
  persistence (`video_clips`/`pose_extractions`/`attempt_evaluations`), rendered stills uploaded
  - all checked directly in Supabase and in `devtools/review`.
- `devtools/review`'s four API routes against live data, and the actual rendered page in a real
  browser (confirmed images load - first attempt looked broken but was a screenshot-timing
  artifact, not a real bug, confirmed via `img.complete`/`naturalWidth`).
- `npm test --workspace pipeline` → 109/14, `npm test --workspace coach` → 18/4,
  `npm test --workspace supabase-client` → 7/1. `npx tsc --noEmit` clean in all five workspaces.
  `npm run check-state --workspace scripts` → ok.
- Did not re-verify RLS/storage isolation this session (no `SUPABASE_PUBLISHABLE_KEY` on this
  machine) - nothing touched that area, so no reason to expect it moved.

**Still open**

- Get a working `ANTHROPIC_API_KEY` in, then actually read what Claude says about a real
  attempt before calling the loop validated.
- Multi-sport generalization - next up, sequenced after the above since judging output quality
  on a broken key isn't possible yet and shouldn't be deferred further by a bigger detour.
- Commits from this session are local only, not pushed - wanted the API-key blocker and the
  laterality-variance note surfaced before pushing.

