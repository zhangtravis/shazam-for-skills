# Session notes

Newest first. One entry per work session. Written for each other, not for Claude.
Plain language. If you use a term, use the real name of the thing.

---

<!-- PREPEND NEW ENTRIES DIRECTLY BELOW THIS LINE -->

## 2026-09-11 — Richard (agent): hosted API redeployed to current main; four real-device UI fixes

**TL;DR:** Continuation of the same day's real-device testing thread (see the JPEG-perf entry
below). Richard gave a second round of UI feedback after using the app with demo videos: a
misplaced flaw-callout circle, raw degrees in the coaching UI, a slow Recent/This-skill toggle,
and "too white and blue." All four are fixed. Separately, diagnosed and fixed the "Not detected"
phases he was seeing: the hosted API was 34 commits stale, and with his explicit go-ahead,
redeployed it live.

**The hosted redeploy - real production infra, done carefully:**

The hosted `api`/`coach-worker` functions were still running whatever `main` looked like on
2026-09-11's original deploy - 34 commits behind by the time this session ran, including the
phase-anchor-collapse fix. Since `submit-extraction` re-derives phases server-side and never
trusts the client (ADR 0015), a stale server can genuinely disagree with a fresh phone on a hard
clip and silently drop the mismatched phase's still - exactly the "Not detected" pattern Richard
described. Followed `docs/DEPLOYMENT.md`'s sequence: `hostingMigrations.ts` (idempotent, all 3
already-recorded), `build-edge`, local Deno verify (4/4), `supabase functions deploy api
coach-worker`, then `hostedAcceptance.ts` post-deploy - **11/11**, including a real Claude call.
Two of these steps (the migration apply and the actual `functions deploy`) got blocked by the
auto-mode classifier as touching live infra - Richard ran those himself from `!` after I explained
exactly what each one does and why; I ran the safe/local/read-only steps myself.

**The four UI fixes, from feedback with concrete evidence, not guesses:**

1. **Flaw-callout circle placement.** Not a coordinate bug - pulled the actual attempt from the
   live database. The math was right (right side → right ankle landmark), but that landmark's own
   MediaPipe visibility was **0.157**, way under the app's 0.5 confidence bar - a real
   zoomed-out-footage tracking problem, not a placement error. The skeleton already dims
   low-confidence joints; the callout circle didn't. Now it does
   (`pipeline/src/overlay.ts`) - pure JS, live on next reload, no rebuild.
2. **Degrees removed from the coaching UI.** `MetricRow.tsx`: angle metrics now show only "In
   range" / "Focus here", never the raw number - nobody reasons about their own elbow in degrees.
   Seconds and ratios stay numeric.
3. **Session-history caching.** Toggling Recent ↔ This-skill was refetching every time, and
   "Recent" fans out into one `listAttempts` call per skill - now cached per (filter, skill,
   retry, justCompleted) key in a ref, so a repeat toggle is instant with zero network calls.
4. **Palette warmed off blue-and-white.** Every neutral (background, both text colors, dividers,
   dark chrome) was in the blue family, plus a corporate-blue accent - this is what "feels like a
   B2B dashboard" traced to, concretely. Moved to warm neutrals + a burnt-orange accent, left the
   existing red/amber/green states and the pose-overlay yellow untouched. Token-only change
   (`app/theme.ts`) - every screen already reads `colors.*`, so this reaches the whole app.

**What this means for you:** rebuild on EAS before judging the JPEG or ankle-circle fixes visually
- actually, the ankle-circle and degree/caching/palette fixes are pure JS and show up on a plain
reload; only the JPEG-encoding fix needs a native rebuild. The hosted API is now current with
`main` as of this push - if you deploy again later, re-run `hostedAcceptance.ts` the same way to
confirm, and remember the two steps that need a human: migration apply and `functions deploy`.
The "not detected" fix is a hypothesis with strong supporting evidence (34 commits including the
exact relevant fix, matching symptom pattern), not something re-tested against the specific
attempt Richard saw - worth confirming it's actually gone next time he uploads a hard clip.

Gates run before this push: `npm test --workspace pipeline` (270), `npm test --workspace app`
(167), `npm run check-state --workspace scripts`.

## 2026-09-11 — Richard (agent): tennis-forehand real and proven end to end; tennis-backhand's contact phase still unsolved

**What changed:** Went through `.claude/skills/adding-a-movement`'s full process for tennis
(issue #22) - screening real harvested clips, hand-verifying phase detection against real frames,
authoring `content/skills/tennis-forehand.json` and `content/skills/tennis-backhand-one-handed.json`,
ingesting via the real production path, and proving one real coaching output end to end.

**Forehand works. Read this part if you're touching it next.** Its `contact` phase (the hardest
part) is `global_extremum_after` on a new measurement, `armExtension` - world-space wrist-to-shoulder
distance. Neither `wristYImage` nor `elbowAngle` alone could find contact on real clips (see the
doc comments on both in `pipeline/src/angles.ts`/`strategies.ts` for the specific real-clip
evidence, not restated here so this note doesn't drift from it). Ingested for real:
`npm run ingest-references-ios tennis-forehand` did a real Xcode build and real iOS Simulator
extraction on 5 real clips - `reference_bands` built from 3 (2 excluded on ambiguous laterality,
ADR 0011's usual honest gap, same shape as basketball's). Then `devtools/review`'s live-run went
all the way through on one of those clips: real Claude coaching, 4/4 stills, `ok=true` - and a
basketball clip through the same path afterward as the regression check, unchanged, 6/6 in band.
**Not proven:** the app, the real `api`→`workers` queue, or a real never-before-seen attempt (the
live-run test used one of the training clips itself) - same caveat golf's ADR 0016 already logs
for its own live-run proof.

**Backhand does not work - do not treat the skill file as done because it loads.**
`tennis-backhand-one-handed.json` exists and validates, but its `contact` phase is unreliable: a
one-handed backhand's finish reaches further from the shoulder than contact does (backward from
forehand's wrap-around finish), so `armExtension`'s global max lands on the held finish on 2 of 4
real clips, confirmed by overlaying the actual frame (arm at full overhead extension, well past
contact). A local search from `backswingTop` was tried too and never stabilized across a full
window sweep (9 through 61) on any of the four clips. No metrics, no fixtures, no test file exist
for backhand - don't build coaching content on top of it. Next session should try a genuinely
different signal (something that doesn't get fooled by "further from the shoulder = later in the
swing"), not another variation on the same one.

**Two real bugs fixed in the shared ingest tooling, not tennis workarounds - these would have hit
basketball or golf's next re-ingest too:**
- `scripts/iosExtraction.ts` picked the Simulator OS version by regex-parsing the runtime
  identifier (`...iOS-18-3` → `"18.3"`). The actual installed runtime is `18.3.1`, so
  `xcodebuild -destination OS=18.3` found no matching device and every clip failed with "no
  available devices matched the request," even though a device named correctly clearly existed.
  Now reads the runtime's own `version` field.
- `scripts/ingestReferencesIOS.ts`'s "already ingested, skip" check only tested for a
  `video_clips` row, not a `pose_extractions` row. A clip that uploaded fine and then failed
  extraction (exactly what the bug above caused, for real, mid-session) looked identical to a
  fully-ingested clip on retry - it got silently archived having never been extracted at all.
  Now requires both rows before skipping.

**What this means for you:** if `npm run ingest-references-ios` ever reports "already ingested"
for a clip you know just failed, that used to be this bug; it's fixed, but check your own
`reference-archive/` for clips that got archived under the OLD code without ever getting a
`pose_extractions` row (the fix does not retroactively repair those - `getVideoClipByLabel` will
now correctly say "resuming extraction" for them, but only if you move the file back into
`reference-inbox/` yourself first; that's why `tennis-forehand`'s inbox needed clips moved back
from its archive mid-session, see `reference-archive/tennis-forehand/` if you want the history).
Two new shared-vocabulary primitives now exist for any future skill: `armExtension`
(`pipeline/src/measurements.ts`) and the `global_extremum_after` phase strategy
(`pipeline/src/strategies.ts`) - both real, generalizable additions, not tennis-specific hacks.

**Verification:** `npm test --workspace pipeline` → **270 passed**. `npm run check-state
--workspace scripts` → ok. Nothing committed yet - a concurrent session (same machine, different
window) had uncommitted work of its own in-flight in `app/components/MetricRow.tsx`,
`pipeline/src/overlay.ts` and `pipeline/test/overlay.test.ts` at the same time; only the
tennis-related files are staged here to avoid bundling someone else's in-progress work into this
commit under this message.

## 2026-09-11 — Richard (agent): real device testing unblocked; a real perf bug fixed; first UI feedback pass

**TL;DR:** Same day as the entry below, different thread - Richard tried actually using the app
on a real iPhone with demo videos after pulling Travis's changes, and hit three real blockers in
a row. All three are fixed. Then he gave a first round of UI/UX feedback; one skill-agnostic copy
bug and one real performance bug are fixed from that, the rest (visual "feel") is still open.

**1. `eas build` 403ing on Apple auth.** Root cause was NOT this repo - `eas-cli` was 2 major
versions behind (22.0.0, now 24.3.0) and, more specifically, `~/.app-store/auth/`'s cached Apple
Developer Portal session for `popcorn20020806@gmail.com` (the account with the actual Apple
Developer membership) was 19 days stale. Cleared it so `eas-cli` does a clean login instead of
reusing it. This is local machine state, not something a `git pull` fixes for you if you hit the
same thing - if `eas build` 403s on "Logging in..." for you too, check `eas --version` and
consider clearing your own `~/.app-store/auth/<your-apple-id>/cookie`.

**2. Uploads timing out with `fetch failed: ... request timed out`.** `app/.env` had
`EXPO_PUBLIC_API_URL` pointing at a literal LAN IP (`192.168.0.167`) left over from a previous
network - this Mac's real IP had since changed, and nothing was even listening on that port
locally any more. Pointed it at the hosted API instead (`https://oshmuikxslystkvdomff.supabase.co
/functions/v1/api`, `EXPO_PUBLIC_API_AUTH=anonymous`) - the same config already proven end-to-end
in the entry below. **Also local-machine state, not a repo fix** - if you hit this, check
`ipconfig getifaddr en0` against whatever's in your own `app/.env`, or just use the hosted URL.

**3. `expo-secure-store` wasn't actually installed** despite being a real dependency in
`app/package.json` - `npm install` at the repo root wasn't re-run after the last pull. Ran it;
`package-lock.json` picked up the change (committed with the perf fix below, not separately).

**What changed in the repo, from first UI feedback:**

- `app/lib/clipDuration.ts`'s too-long-clip message said "just the swing" - not skill-agnostic
  (a tennis or golf attempt got basketball-shaped copy). Now "just your attempt", matching the
  app's existing voice elsewhere.
- **Real perf bug, not a guess: attempt overlay stills were PNG, should always have been JPEG.**
  Every rendered still (base skeleton + flaw callout) is a fully opaque flattened composite -
  `format.opaque = true` on the Swift side, zero transparency anywhere - so PNG's lossless
  encoding was paying 5-10x the bytes for nothing, on both the phone's upload and the results
  screen's download of the same image. This is likely a meaningful chunk of "upload and feedback
  loading take too long." Changed together, to keep the "one geometry, two rasterizers" contract
  pipeline/src/overlay.ts documents: `OverlayRenderer.swift` (`pngData` → `jpegData(quality:
  0.9)`), `scripts/renderAnnotatedFrame.ts` (the node-canvas mirror used for reference clips,
  same quality), and `supabase-client/src/paths.ts`'s `renderedFramePath` (`.png` → `.jpg`).
  **Needs a new EAS build to take effect** - it's a native Swift change, a JS reload won't do it.
  Pre-existing `.png` objects in `rendered-frames` are now orphaned, not migrated - fine, this is
  pre-launch test data, not real users.
- Did **not** chase every possible perf win - Richard explicitly asked for low-hanging fruit only,
  not a deep pass. Didn't profile the landmarks-JSON upload size, the on-device MediaPipe
  inference time, or the results-screen fetch waterfall - any of those could still be worth a
  look if the JPEG change alone doesn't feel like enough.
- The "reloading" banner Richard saw repeatedly during upload almost certainly is **not** app
  code - grepped the whole app for "reload" and any banner/toast component and found nothing that
  produces that text. Best-evidence guess: Expo/Metro's own dev-client reload indicator,
  triggered by the Metro websocket connection getting disrupted by the phone's heavy local
  CPU/network load during on-device extraction + upload. Should not appear at all in a real
  TestFlight/production build (no Metro attached) - worth confirming next time one exists.
- **Not started:** the bigger "make it feel like Snapchat, not a B2B dashboard" ask. That's a real
  design-direction conversation (colors, motion, copy voice, information density), not a bug fix -
  flagged, not attempted blind.

**What this means for you:** rebuild on EAS before judging the perf fix - it won't show up on a
device still running the last build. If `eas build` or a real-device upload ever 403s/times out
for you the way it did for Richard, it's almost certainly your machine's stale `~/.app-store/auth`
cookie or `app/.env`'s IP, not a new repo bug - check those first. The Snapchat-feel UI work is
still fully open; nothing in this entry moves that forward.

Gates run before this push: `npm test --workspace pipeline` (256 passed), `npm test --workspace
app` (165 passed), `npm test --workspace api`/`supabase-client`/`workers`/`scripts` (all passing
except the pre-existing, documented `rlsIsolation.test.ts` env gap), `npm run check-state
--workspace scripts`.

---

---

## 2026-09-11 — Richard (agent): reference-clip curation fixes; #39/#40/#41 re-scoped

**TL;DR:** Worked through Travis's wrap-up punch list. Two real bugs found and fixed (basketball's
mislabeled `referenceView`, a date-in-label bug that would silently double-count re-ingested
reference clips); three issues re-scoped based on live data, not guesses. Also: my own uncommitted
rotation-handling fix from an earlier session turned out to be fully superseded by Travis's `fix
pose`/`update so pose estimation works` commits — dropped (stashed, not deleted, in case it's ever
wanted: `git stash list`).

**What changed:**

1. **`content/skills/basketball-free-throw.json`: `referenceView` was `"coronal"`, now
   `"sagittal"`.** Checked live `canonical_yaw_degrees` on all 11 registered basketball reference
   clips - every one folds to `sagittal` under `classifyCameraView`. The old value was backwards
   relative to the skill's own validated fixtures and its actual live data. This also resolves why
   `#40`'s basketball evidence looked alarming: that evidence used `real-clip-free-throw-back.json`,
   a `pipeline/test/fixtures/` fixture that was never a live reference clip - it demonstrated the
   *mechanism* correctly but doesn't describe anything happening in production for basketball.
2. **Fixed `labelFor()` in `scripts/ingestReferencesIOS.ts` and `scripts/ingestReferences.ts`.**
   Labels embedded the ingestion day (`<skill>-<day>-<hash6>`) despite being the dedup key
   (`getVideoClipByLabel`, backed by the `video_clips(skill,label)` unique index). Re-ingesting an
   already-seen mp4 on a later day produced a different label, missed the dedup check, and would
   silently double-count that clip in the band - no error, no warning. Checked the live database
   directly: no duplicate currently exists, but the next same-file-different-day re-ingestion would
   have hit it. Fixed to pure content-hash (`<skill>-<hash10>`, no date). Filed as **#47** (already
   fixed at filing time, for traceability).
3. **`#40` re-scoped from basketball to golf**, with live evidence: checked golf's actual
   `canonical_yaw_degrees` on all 5 contributing reference clips - 3 fold `sagittal`, **2 fold
   `coronal`** (`-32.0°`, `-44.2°`) against a declared `referenceView: "sagittal"`.
   `rebuildBand.ts`'s `mixedViewWarning` fires on any disagreement regardless of majority, so this
   already fired on golf's last `ingest-references-ios` run - it's advisory-only (a console
   warning), never surfaced anywhere durable, so nobody acted on it. Real, live, non-confounded
   instance of exactly what `#40` describes. Flagged in the issue that a golf swing's large
   in-motion rotation might make `canonical_yaw_degrees` (a whole-clip average) unreliable here
   rather than those 2 clips actually being mis-angled - worth an eyeball check before assuming
   they need to be pulled.
4. **`#41` re-scoped**: verified directly that the same `setup === dip` misdetection also corrupts
   `kneeBend` (166.2° at the wrong frame vs ~121° at the true dip), not just `elbowAngle` as
   originally filed. Retitled to cover both; root cause (the backward search in `keyEvents.ts`
   locking onto the pre-shot hump) is still open - not fixed this session.
5. **`#39` closed.** Its filed scenario (a clip registered `role='reference'` then silently
   re-run and graded as an attempt) is unreachable now for two independent reasons: the
   self-grading guard in `analyzeAttempt.ts` (landed 2026-08-23, see the archive) and the fact
   that the live band only pools `source='synthetic'` extractions, which the old `downloads/`-
   seeded clips never carry. Filed **#46** for the three concrete gaps this left open:
   `extractReferencePoses.ts` has zero role/source guard and would fully resurrect the original
   risk if anyone runs it; the deprecated `analyzeAttempt.ts`/`seedReferenceClips.ts` still share
   `downloads/` as a directory (left that way on purpose per the 2026-08-23 note, since production
   has full separation); and the "clip not in the band" cross-check that closed `#39` was only
   run against a clip that turned out to already be excluded from the band on other grounds, so it
   never really exercised the guard's actual failure mode end to end.

**Not done, and why:** the "3 uncommitted files (`--allow-ambiguous-laterality` opt-in)" item from
Travis's list isn't on this machine - `git log --all -S` finds no trace of it anywhere in history,
confirmed this is local, uncommitted work on Travis's machine. Nothing for me to commit here;
flagging so it doesn't fall through a crack thinking it's done.

**Gates run:** `npm test --workspace {pipeline,app,coach,api,workers,skill-registry,reference-bands}`
all green (256/165/58/52/20/39/14) before this push; `npm run check-state --workspace scripts`
passing.

**What this means for you:** if you re-run `ingest-references-ios` for golf, expect the
`mixedViewWarning` to fire again (it's advisory, won't block) - that's the `#40` finding, not a
new regression. If you pull an older local checkout of `ingestReferencesIOS.ts`/
`ingestReferences.ts` and re-ingest a clip you'd already ingested before this fix landed, you'll
get a genuinely new `video_clips` row for it (correct, new behavior) rather than the old
same-day-only dedup - that's expected, not a bug.

## 2026-09-11 — Opus (agent): a phase can no longer collapse onto its own anchor

**What changed:** `pipeline/src/strategies.ts`. Both anchor-relative walks —
`nearestLocalMaxBackward` (basketball's `setup`, from `dip`) and
`nearestLocalExtremumForward` (golf's `top`, `impact`, `finish`) — used to stop at the first
step where the smoothed signal stopped improving. Because `bestIdx` is seeded to the anchor,
a single bad comparison returned the anchor unchanged, and the phase was reported at exactly
the frame it was located from. On the results card that is two phases sharing one still, which
reads as "the setup phase wasn't detected". Seen in production that morning on clip
`e93f1e53-6103-4083-8fb4-64b1270f8587`: `{"dip":102,"setup":102,...}`. The bug predates the
per-phase-coaching work; it was just visible for the first time once the card drew a still per
phase.

Both walks now tolerate `REVERSAL_TOLERANCE_FRAMES = 1` consecutive non-improving steps before
they accept a reversal. `bestIdx` still only moves on an improving step, so the walk steps
*over* a one-frame wobble but can never come to rest on it — the answer is always a frame the
signal actually climbed to. The full reasoning, both failure modes and the k sweep are in the
comments on `REVERSAL_TOLERANCE_FRAMES` and `nearestLocalMaxBackward`, not in a document.
`docs/handoffs/2026-09-11-phase-anchor-collapse.md` is marked resolved and kept as the record
of how the bug was found.

Three things the handoff left open, settled with measurements:

- **`k = 1`.** Swept k in 0..5 over all eleven real clips. k=1 changes no phase index anywhere;
  k=2 moves free-throw-right's setup 78 → 65; k=3 moves back's dip and setup and woman-left's
  setup; k=4 also moves woman-left2, woman-top-right and golf-slowmo's finish. 1 is the largest
  tolerance that is provably free, and the artifact it exists to defeat is one frame wide by
  construction — only the anchor carries the full one-sided window bias.
- **Both walks.** The mirror was not hypothetical. The time-reversed production series collapses
  through the forward walk too (new test), and golf resolves three of its four phases there.
- **Truncated smoothing is still load-bearing.** The obvious question was whether tolerance makes
  the truncation unnecessary. It does not: full-series smoothing *with* the tolerance still fails
  all three sharp-V guards. A symmetric window doesn't nudge a sharp extremum, it flattens it
  across the window's half-width, so that inversion runs several frames and one frame of
  tolerance can't cross it. The two mechanisms need two different defences.

**Verification:** `npm test --workspace pipeline` → **256 passed** (was 252; four new
"anchor collapse" cases). The two plateau cases failed first, as
`AssertionError: expected 19 not to be 19` and `expected 6 not to be 6`; the two sharp-V cases
pass under today's truncation and exist to stop the rejected full-series patch coming back.
`keyEventsSmoothingBoundary.test.ts` both cases still pass. `npm run check-state --workspace
scripts` → `checkState: ok`. Downstream: coach 58 · app 165 · api 52 · workers 20 ·
supabase-client 35 · reference-bands 14, all passing.

**The fixtures said nothing moved. The real reference clips say otherwise — read this part.**
Phase indices for all eleven clips in `pipeline/test/fixtures/` are byte-identical before and
after. That was my first answer and it was wrong as a statement about reference data, because
**the fixtures are not the reference extractions.** They came from a different extraction path;
the reference clips in `pose_extractions` are on-device iOS landmarks, which are noisier and trip
the boundary artifact far more often. Recomputing all sixteen reference clips from their stored
landmarks under the old walk and the new one, the fix moves **7 of 16**:

```
clip                          old (stop on first)   new (tolerate one)
free-throw-20260803-cfa35e    dip 90, setup 90      dip 90, setup 72    collapse resolved
free-throw-woman-left         dip 79, setup 79      dip 79, setup 75    collapse resolved
free-throw-woman-left3        dip 101, setup 101    dip  74, setup 55   collapse resolved
free-throw-right              setup 75              setup 65
free-throw-right3             setup 26              setup 22
free-throw-woman-top-right    dip 44, setup 43      dip  26, setup 26
iron-swing-20260827-5511e2    finish 306            finish 308
```

`woman-left3` is the one worth looking at: `release` is 102, and the old code put **both** `dip`
and `setup` at 101. Two phases pinned one frame off the release, on a clip that is calibrating
everybody's tolerance band. That is the production defect, in the reference set, live.

Two honest caveats. `woman-top-right` moves 44/43 → 26/26, i.e. it *starts* sharing a frame —
though 26/26 is exactly what that clip's fixture has always produced, and
`realClipCoverage.test.ts` already documents it as anomalous, possibly not free-throw footage at
all. And the golf `finish` shift of 2 frames on one clip is small but real.

**What this means for you:**

1. **Only ONE band-contributing extraction is affected by this fix.** Bands are built from clips
   with `source = 'synthetic'` only (ADR 0011 — the eight clips seeded from `scripts/downloads/`
   carry `source = null` and cannot define correct form), so basketball's band comes from 3
   extractions and golf's from 5. Of those 8, this fix moves exactly one: `cfa35e`, whose `setup`
   goes 90 → 72 — the collapse being repaired. `elbowAngle` and `stanceWidthRatio` are measured at
   `setup`, so those two metrics change for one of basketball's three contributing clips. **Golf's
   band is untouched**: the only golf clip that moves is `5511e2`'s `finish`, and no golf metric
   is measured at `finish` (they sit at `address`, `impact`, `top`). Most of the clips whose
   numbers move — `right`, `right2`, `woman-left*`, `woman-top-right` — are not in any band at all.
2. **Applied, on Travis's go-ahead — this is now done, not pending.** Two new scripts:
   - `npm run verify-reference-phases --workspace scripts` — **read-only**. Recomputes every
     reference clip's phases from stored landmarks and reports what moved. Run it before and
     after any phase-detection change; the fixture suite cannot answer this, as this session
     proved.
   - `npm run reanalyze-references --workspace scripts` — **dry run by default**, `--apply` to
     write. Re-derives phases and metrics from stored landmarks and writes them back, then tells
     you which bands to rebuild. It writes through a new
     `SupabaseStore.updatePoseExtractionAnalysis`, which never touches `landmarks` — there are
     tests for exactly that, since landmarks are the one column that cannot be recomputed.
     Attempts are deliberately never re-analysed: an old attempt keeps the numbers the athlete
     was actually shown. `--apply` backs up every row it is about to overwrite FIRST, because an
     UPDATE is not versioned and the previous derived numbers cannot be recomputed once the code
     that produced them has moved on.

   **What the run did, 2026-09-11:** 10 rows rewritten, landmarks untouched, backup at
   `scripts/output/reanalyze-backup-2026-09-12T03-29-37-007Z.json` (10 rows, no `landmarks` key —
   checked). `verify-reference-phases` now reports **0/16 drift**, down from 10/16: every
   reference extraction reproduces from its own landmarks. Then both bands rebuilt.

   **Golf's band came out byte-identical**, exactly as predicted — the only golf clip that moved
   was `5511e2`'s `finish`, and no golf metric is measured there.

   **Basketball's band did not, and the reason is not the one you would guess.** It now builds
   from **2 clips instead of 3**, and every metric dropped from `confidence=ok` to
   `confidence=low`:

   ```
   metric                  before (n=3, ok)          after (n=2, low)
   elbowAngle              [101.031, 126.948]        [ 97.045, 117.045]
   kneeBend                [118.375, 167.270]        [156.788, 176.788]
   elbowFlare              [ 44.646,  54.646]        [ 46.340,  56.340]
   stanceWidthRatio        [  0.545,   0.845]        [  0.562,   0.862]
   releaseElbowExtension   [143.406, 159.406]        [143.466, 161.437]
   followThroughHold       [  0.350,   1.050]        [  0.532,   1.232]
   ```

   The drop from 3 clips to 2 is `free-throw-20260803-cfa35e` being excluded on ambiguous
   laterality, and **the re-analysis did not cause it**: `reference-bands/src/rebuildBand.ts:131`
   derives that exclusion from `e.landmarks` alone, which nothing here touched, so any rebuild
   would have dropped the clip. The old band row simply predates a rebuild. I did not run
   `rebuild-band` before re-analysing, so this is a code-reading attribution rather than a
   measured one — the line is unambiguous, but it is the one control I skipped.

   **The thing actually worth acting on, now filed as #45:** basketball's band is built from 2
   clips against ADR 0011's floor of 5, and `rebuildBand` calls that "a smoke-test artifact, NOT a
   reference". That was already true at 3. Two of the clips it does have (`woman-right` at 0.2%
   margin, `cfa35e` at 1.1%) are laterality coin flips — issue #9.

   **Travis's call: keep the 2 clips for the MVP.** Worth recording why, because "use more clips"
   looks obviously right and is not. Three things decided it:
   - At `n < 3`, `pipeline/src/diff.ts:53` (`clamp(scaledSpread, tolerance, ceiling)`) falls back
     to the hand-authored per-metric `tolerance` in the skill file. So the 2-clip widths are
     deliberate numbers, not noise — only the means come from the two clips.
   - Pooling the 8 `source = null` clips (which would give 9, not the 5 that came up in
     conversation — 5 is golf's count) makes the band WIDER, and a wider band under-flags. It
     would tell a user with poor form that their form is good, which is the worst failure a
     coaching demo can have. They are uncurated footage across mixed camera angles, and
     `rebuildBand` already warns that view-sensitive metrics read camera angle as form variation.
   - Adding `cfa35e` back to reach 3 would flip `confidence` to `ok`, but **nothing reads
     `confidence`** — it appears nowhere in `app/`, `coach/`, `api/` or `workers/`. It would buy
     a label for the price of a clip whose shooting arm the code cannot identify.
3. **The 10-of-16 drift between stored and recomputed is almost entirely pre-existing, and now
   explained.** Running the check under the OLD walk gives the same 10 — so this fix did not
   create it. Two causes, both boring once seen:
   - **Nine clips: the stored rows predate the phase-strategy work.** The basketball rows were
     written 2026-08-01 and 08-03; `e4930fe` (strategies extracted), `1f7f704` (skill-declared
     phases) and `c9e69da` (declarable smoothing window, default 9) all landed 2026-08-23/25.
     Only `dip` and `setup` move on these — exactly the two anchor-relative phases. Expected
     staleness, not a lurking bug.
   - **`woman-right` is a laterality coin flip, not a phase problem.** Its stored
     `shooting_side` is `right`; today's code resolves `left`, which is why all four phases move
     including `release` (a global extremum — nothing to do with the walk). The margin is
     `marginRatio 0.0021`, i.e. 0.2%, and `lateralityConfident` is **false**, so it is already
     excluded from the band. `laterality-ground-truth.json` says `right`, and the fixture copy of
     this clip still resolves `right` — the stored extraction's landmarks are from a different,
     earlier run. This is issue #9 territory (ambiguous laterality), worth its own look, and
     `cfa35e` sits in the same boat at 1.1% margin — except `cfa35e` **is** in the band despite
     being unconfident, which is worth a second look on its own.
4. `back`, `woman-left2` and `woman-top-right` still report `setup == dip` on the fixtures, and
   that is correct, not residue of this bug. Their first comparison fails by 0.43-0.81 units of a
   genuinely rising knee angle — the docs/PIPELINE.md §6.4 "no distinct static dip" case. The
   production defect failed by a fraction of a degree. I measured the difference rather than
   assuming they were the same fault.

---

## 2026-09-11 — Opus (agent): per-phase coaching lands on the results card, not deployed yet

**What changed:** Branch `per-phase-coaching` (`439f976..27739d7`, 12 plan tasks plus one
approved out-of-plan UI change). The results card used to show only raw angle deltas per phase;
`CoachOutput.perPhaseFeedback` had carried a coaching line per phase since the coach package
shipped, and the card discarded it. Now every phase gets a severity verdict chip
(`good`/`minor`/`major`, computed from the diff — never trusted from the model, so a `good` chip
can never sit above a flagged `MetricRow`), a headline, and up to three labelled beats (WHAT
HAPPENED / WHY IT MATTERS / WHAT TO FEEL). WHY IT MATTERS is grounded in `whyItMatters`, a
mechanism line authored per metric in `content/skills/*.json` — the model may only combine and
rephrase the flagged metrics' lines, never assert a mechanism they don't contain. The flaw
callout is coloured by severity and mirrored onto the *reference* still via a new
`GET /v1/skills/:id/reference-frames` route, drawn client-side as a positioned ring rather than
a second render pass (`docs/PIPELINE.md` §11 has the reasoning). Stills stack instead of
splitting the card below 800px card width. Out-of-plan: the upload stage now shows a real
determinate progress bar instead of a spinner (the `analyzing` stage keeps its spinner
deliberately — no progress signal exists there, and a stalled bar previously got misread as a
stuck upload). Design: `docs/superpowers/specs/2026-09-10-per-phase-coaching-design.md`. Full
task-by-task ledger, every ruling, every deferred finding:
`.superpowers/sdd/2026-09-10-per-phase-coaching/progress.md`.

**Verification:** `npm test --workspace pipeline` → 252 passed · `npm test --workspace app` →
165 passed · `npm test --workspace coach` → 58 passed · `npm test --workspace api` → 51 passed ·
`npm test --workspace workers` → 20 passed · `npm test --workspace skill-registry` → 39 passed ·
`npx tsc --noEmit` clean in `app/` and `api/`. Travis ran the new coaching end to end on a real
iPhone against a local `api` + `coach-worker` on the LAN, talking to the production database,
and confirmed the new results card renders — the strongest evidence this branch has, but it is a
device run against a **local** backend, not the hosted one.

**Explicitly NOT verified, so don't assume it:** nothing on this branch is deployed —
`origin/main` is `7c83428`, the hosted `api`/`coach-worker` Edge Functions still run the old
code, and a deploy is planned but hasn't happened. The Task 12 browser check (stacked stills at
390px/1200px via `expo start --web`) never completed — the hosted API's empty
`API_ALLOWED_ORIGINS` means the browser gets no CORS response and no completed attempt to render
a results card from, so the layout was seen on a phone, never in a browser. Coach-call latency
was not measured against the larger, phase-flagged output the model now returns — ADR 0012's
13-15s baseline (of a 23-25s total) is unconfirmed for this branch; if you measure it and the
total has grown past roughly 35s, that's the signal to revisit the one-call design over the
two-call split the spec rejected. The hosted acceptance run hasn't been re-run against this
branch's code.

**What this means for you — two things that will bite if you miss them:**

1. **`coach_output` rows now carry a different shape.** Rows written before this branch have
   only a `feedback` string; the app renders those through a legacy branch keyed on
   `observation` being absent. Do not remove that branch while pre-branch rows can still appear
   in a history list — old attempts will never show the new verdict/beats format, only attempts
   coached after this branch merges and deploys will.
2. **Every new skill file must author `whyItMatters` on every metric, or `validateSkill` throws
   at load.** If you're adding a movement, `.claude/skills/adding-a-movement/SKILL.md`'s Phase 4
   checklist now says so — one sentence, true of the measurement (not of an athlete), pointer to
   the spec's §3.

Also worth knowing, not a decision, just a data point: `vitest` doesn't typecheck, and this
branch shipped a real `tsc --noEmit` error its own green suite couldn't catch (Task 9's
`Severity` re-export) plus an earlier one on Task 8 (a `Side | null` strict error). CLAUDE.md's
two required gates are `npm test --workspace pipeline` and `npm run check-state --workspace
scripts`; `tsc --noEmit` isn't one of them and has now caught two real problems this branch.
Worth considering as a third gate — not something this session decided on its own.

Deploy order, per Travis: this docs commit → a final whole-branch review → push the branch and
merge to main → `supabase functions deploy api coach-worker` → `npm run hosted-acceptance`. The
branch adds no migrations, so `supabase config push` is not part of this deploy and — as
always — should never be run blind.

---

## 2026-09-10 — Travis (agent): preview and processing stay in the full-screen camera

**What changed:** Removed the old studio render after recording/library selection.
Capture, preview, analysis, upload and errors share one media surface. Retake and
Upload & process replace the shutter controls; processing stays in the bottom area.
Status-bar text stays light throughout Record, with the dark root default for
Sessions. Native capture and submission handlers are unchanged. Explicit video
bounds fix browser intrinsic-size overflow while preserving the full clip frame.

**Verification:** `npm test --workspace app` → 144 passed;
`npx tsc --noEmit -p app/tsconfig.json` → exit 0;
`npm test --workspace pipeline` → 244 passed. Screen tests cover both clip
sources, stable media surface through processing, upload failure/retry and blur.
Chrome preview inspected with `scripts/downloads/free-throw-right.mp4`.
Hosted browser requests remain blocked by cross-origin policy; native capture,
processing, small-phone layout and safe areas still need device verification.

**What this means for you:** Reload the development client; no native rebuild.
Stopping a recording or selecting a clip no longer opens the old studio page.
Sessions/results remain their own screen. Existing uncommitted work, including
concurrent coach test changes, was preserved. Pull refused the dirty checkout.

---

## 2026-09-10 — Travis (agent): status-bar assertion on the camera screen

**What changed:** Removed native-stack `statusBarStyle` options introduced by
the camera redesign. They require controller-based status-bar appearance, which
the installed phone build disables. The existing `expo-status-bar` component now
sets dark text at the root and overrides it only while Record is focused: light
for capture, dark for review. No native configuration or dependencies changed.

**Verification:** `npm test --workspace app` → 143 passed (including capture,
review, retake and blur status-bar regression); `npm test --workspace pipeline`
→ 244 passed; `npx tsc --noEmit -p app/tsconfig.json` → exit 0.
Simulator access failed, so the native crash fix still needs phone confirmation.

**What this means for you:** Reload the installed development client; no native
rebuild is needed for this change. Check camera text is light and Sessions text
is dark. Existing uncommitted work was preserved; `git pull` refused the dirty
checkout, and issue #8 could not be fetched because GitHub was unreachable.

---

## 2026-09-10 — Travis (agent): full-screen camera first page

**What changed:** Record now opens on an edge-to-edge camera with a white shutter,
Library and Flip below, skill selection and Sessions above, and framing tips in
an on-demand modal. The review/processing studio and recording lifecycle remain.
The native stack switches status-bar contrast between capture and review.
Apple design guidance informed safe-area placement, readable control surfaces
and 44-point minimum touch targets. No new native dependencies.

**Verification:** App tests 142/142, pipeline tests 244/244, app TypeScript exit 0.
No browser was available through the computer-use tool, so visual/device checks
remain pending; these tests mock native camera behavior.

**What this means for you:** Reload the development client to see the new first
page. Test live capture, short phones/landscape, large text and safe areas on the
phone before calling the visual design verified. Issue #8 remains open; this
session does not satisfy its device acceptance checks. Changes are uncommitted.

---

## 2026-09-11 — Travis (agent): the backend is deployed, and a phone has used it

**TL;DR:** the hosted backend is real, and a real iPhone completed an attempt on it
end to end. Read the `supabase config push` warning below before you touch project
settings - it cost this session an outage.

**What changed:** The Supabase rollout in the previous entry actually ran. On project
`oshmuikxslystkvdomff`: the two hosting migrations applied, function secrets uploaded,
`api` and `coach-worker` deployed, Vault given `coach_worker_url` and `coach_worker_secret`,
and the `coach-worker-recovery` cron job enabled.

**Read this part even if you skip the rest.** `supabase config push` is not a partial
override and it is not safe to run blind. It pushes every setting it manages, and any key
your `config.toml` omits goes up as the CLI's *local-development* default rather than being
left alone. Ours declared four keys. One push - aimed at turning on anonymous sign-ins -
rewrote the live project: dropped `pgmq_public` from the exposed API schemas, disabled TOTP
enrolment and email confirmations, shortened the email OTP to 6 digits, and cut the email
rate limit from 1 minute to 1 second. Worse, it applied with no prompt at all, because the
CLI detects agent execution and auto-confirms; and with `--agent no`, each service prompt is
`[Y/n]`, so a prompt that hits end of file answers *yes*. The only safe preview is one `n`
per service prompt:

```sh
printf 'n\nn\nn\nn\n' | supabase config push --project-ref oshmuikxslystkvdomff --agent no
```

All of it is restored, and `supabase/config.toml` now records the project's real values, so
that command prints "up to date" for every service. Keep it that way: a setting you change
in the dashboard and do not mirror into that file gets reverted by the next push. There is
no `config pull` in CLI 2.111.0.

You should not have to remember any of that. `.claude/hooks/guard-config-push.sh`, wired up
as a `PreToolUse` hook in the new `.claude/settings.json`, now refuses any `supabase config
push` that is not the preview form, whoever or whatever runs it, and prints the safe command
in the refusal. `scripts/test/guardConfigPush.test.ts` covers it - including the two ways the
guard itself failed while being written, both of which looked fine on inspection: `grep -o`
exiting 1 on no match let a BARE push through under `set -e`, and a command-splitting attempt
using escapes BSD `sed` does not honour silently stopped matching `cd app && supabase ...`.

That push is also what caused the outage below - worth reading even if you never touch the
backend, because every signal said the system was healthy. The first live attempt hung in
`analyzing` forever. The worker
deployed, answered the 401/202 auth contract correctly, and `pg_cron` woke it every ten
seconds with `net._http_response` recording an unbroken run of `202 {"accepted":true}`.
The queue said otherwise: depth 1, `read_ct` **0**. The job was enqueued and never read.
PostgREST, asked directly, gave the reason - `PGRST106 Invalid schema: pgmq_public`.

`QueueStore` read the queue through the `pgmq_public` schema, which is reachable over
PostgREST only while that schema is exposed - which the config push had just undone. The
hosted *enqueue* never noticed,
because it runs as SQL inside `submit_extraction_and_enqueue` and never crosses PostgREST.
So a half-configured project accepts work and silently drops it. The failure landed in
`EdgeRuntime.waitUntil`, after the 202 was already returned, which is why nothing outside
the database could see it.

Fixed in code rather than only restoring the setting, per Travis's call: migration
`20260911034212_queue_access_via_public_schema.sql` adds `public.queue_send` /
`queue_read` / `queue_archive` (SECURITY INVOKER, execute revoked from `anon` and
`authenticated`, granted to `service_role`), and `QueueStore` calls those. `public` is
always exposed, so the toggle stops being a deployment dependency. Reasoning and the
measurements are in [ADR 0019](docs/decisions/0019-queue-access-without-postgrest-schema-exposure.md).

Two verification gaps that allowed this are also closed. `scripts/edge/verifyRuntime.ts`
was printing PASS while that exact read failed against its own network double, because it
asserted the worker's 202 - which is returned before any work happens; it now records every
RPC the bundle issues, fails on a rejected background task, and requires `queue_read` to
have been called. And `scripts/hostedAcceptance.ts` is new: it runs the whole app flow
against the live project and prints one line per check.

**What this means for you:** The hosted backend is real and you can point things at it -
`https://oshmuikxslystkvdomff.supabase.co/functions/v1/api`. Three things to know:

1. **`app/.env` now points at the hosted API** with `EXPO_PUBLIC_API_AUTH=anonymous`.
   Nothing has run against it yet. A device needs a new native build because
   `expo-secure-store` is a native module - build it on **EAS**, not locally: the Swift 6.2
   vs Xcode 16.2 gap only blocks a local build, two iOS `development` builds already
   succeeded on EAS (2026-08-30), and both iPhones are registered (Apple team ST4VT3SRN7).
   EAS builds *committed* code, so `expo-secure-store` has to be committed first. A dev
   client reads `extra` from the Metro manifest, so `app/.env` on the laptop supplies the
   API URL at `expo start --dev-client` time - nothing needs baking into the build.
   `expo start --web` is separately blocked by CORS: `API_ALLOWED_ORIGINS` is empty, so the
   browser gets no `access-control-allow-origin` and every call fails as
   `TypeError: Failed to fetch`. React Native does not enforce CORS, so this does not affect
   a phone. The open device issue is **#8**, not #44 (which is closed, and is the overlay work).
2. **`npm run hosted-acceptance --workspace scripts` mutates the project it is given.**
   Two anonymous accounts, one attempt, one real Anthropic call per run. It requires
   `HOSTED_API_URL` explicitly so it cannot hit a project by accident.
3. **If you are running a worker locally against the hosted project, pull first.** The old
   `QueueStore` calls `pgmq_public` and that schema is not exposed, so a stale checkout
   reads nothing and looks idle rather than erroring.

Also: `supabase config push` is not safe for this project. Its diff against remote wanted to
drop `pgmq_public` from the exposed API schemas and turn off MFA enrolment and email
confirmations, because our `config.toml` only names a few keys and a push rewrites the rest.
Change single Auth settings in the dashboard. `supabase functions logs` does not exist in
CLI 2.111.0 either - read function logs in the dashboard, or query `net._http_response`.

**The phone works.** EAS `development` build `dda4a325` from commit `131d9af`
(built in the cloud - the Swift 6.2 vs local Xcode 16.2 gap only ever blocked a
*local* build, and two iOS builds had already succeeded on EAS back on 2026-08-30).
Installed on a registered iPhone, pointed at the hosted API through `app/.env`, it
created an anonymous account and completed a library-picked golf clip: attempt
`5db23577`, `complete`, owned, one `ios_ondevice` extraction, `coachOutput.source`
= `claude`. That is the first attempt in this project owned by a real account.

Three device checks are still open, tracked on **#8** (not #44, which is closed and
is the overlay work - `STATE.md` had that reference wrong): the camera capture path
is untested because the proven run used a library pick, SecureStore surviving a
cold start is unproven, and nobody has looked at whether the overlays line up.

**Verified:** hosted acceptance 11/11 against the live project, including a real fixture
reaching `complete` with `coachOutput.source === 'claude'` and exactly one `pose_extractions`
and one `attempt_evaluations` row for the attempt. The scheduled recovery path proved itself
by accident: the attempt stranded by the bug above drained and completed with `source: claude`
once the fix deployed, delivered by `pg_cron` with no API wake-up involved. Local: pipeline
244, app 140, scripts 86 (excluding `rlsIsolation`), api 45, coach 41, skill-registry 37,
supabase-client 35, workers 19. Disposable-Postgres verification PASS including the new
privilege assertions. Deno runtime verification PASS with the strengthened checks.
`npm run check-state --workspace scripts` → ok. No commit or push made.

---

## 2026-09-10 — Travis (agent): the app is now called Skill Issue, and it has an icon

**What changed:** The Expo app's display name is `Skill Issue` instead of
`Shazam for Skills`, and it has a real app icon for the first time — before this it
shipped Expo's default. The icon is three SVG layers in `app/assets/icon/`: a
measured limb in telestrator yellow, the reference limb it should have matched
ghosted 34 degrees behind it, and the joint they pivot on. The gap between limb and
joint makes the pair read as an exclamation mark. Default, dark, tinted, Android
adaptive and favicon variants are all rendered from those sources; the rationale and
the regeneration command are in `app/assets/icon/README.md`.

`StudioHeader` now draws the same mark at 34 px next to a `skill issue` wordmark
instead of the old three-bar wave, and `app/app/index.tsx`'s footer says the new
name. Two tests in `app/components/studio.test.tsx` lock the header's
accessibility label to `app.config.js`'s `name` and check that every icon path the
config points at exists on disk.

**What this means for you:** Only the display name moved. `slug`, `scheme`,
`bundleIdentifier` and the Android `package` are all unchanged, so the EAS project
still resolves, existing development builds still install over each other, and no
deep link breaks. The repository, the workspaces and the Supabase project keep the
`shazam-for-skills` name — renaming those is a separate decision nobody has made.
If you want the icon in an Xcode-native build, feed the three layer SVGs to Icon
Composer rather than the flattened PNGs.

**Verified:** `npm test --workspace app` → 140 passed (was 138). `npm test
--workspace pipeline` → 244 passed. `npm run check-state --workspace scripts` → ok.
Rendered the header at `expo start --web` and read the mark at full size and at
34 px; the icon was checked at 1024, 180, 60 and 29 px and under the Android circle
mask.

---

## 2026-09-10 — Travis (agent): Supabase backend implementation; rollout pending

**What changed:** Added Supabase API and private coach-worker function entry points,
workspace/skill bundling, and a Fetch adapter preserving the existing API routes.
Hosted requests authenticate anonymous Supabase accounts, stamp ownership, scope
history and coaching memory, and enforce persistent per-account attempt quotas.
The app stores refresh credentials securely and coalesces session refreshes.

Coaching now has a bounded hosted runner and explicit provider deadlines. New
additive migrations atomically submit/enqueue and complete evaluations, preserve
existing duplicate history, and define scheduled recovery (initially disabled).
Review caught and fixed late invalid submissions overwriting completed work and
archive failures turning successful evaluations into errors. Local launchers keep
the pre-migration behavior so existing local development can continue.

**What this means for you:** Nothing changes in the running hosted project yet.
Automatic approval review rejected the live migrations, secret upload and Auth
setting change; none ran. The local CLI is linked to Shazam for Skills, but no
function has been deployed. Use [the deployment guide](docs/DEPLOYMENT.md) after
production approval. Do not run blanket database push: pending migration 0011 is
unrelated cleanup. The app now depends on SecureStore, so hosted phone testing
requires a new native development build. Keep the local API URL until rollout.
Anonymous accounts are per installation; existing unowned attempts stay private
to development and are not assigned to newly created identities.

**Verified:** pipeline 244, API 45, workers 19, coach 41, data layer 30,
skill-registry 37, app 138. Offline scripts suite 75 (excludes live row-isolation).
Generated function bundles run in Deno with network doubles; disposable Postgres
passes the real transactional SQL, quota/replay/privilege and scheduler tests.
Required `npm run check-state --workspace scripts` → checkState: ok.
Package typechecks pass except scripts' pre-existing verifyRotationHandling.ts
errors. Live row-isolation initially failed on sandbox networking; no live test
success or hosted runtime performance is claimed. Phone testing remains pending.

Unrelated skills-lock.json and .agents/skills/apple-design changes were preserved;
git pull refused because of those pre-existing edits. No commit or push made.

---

## 2026-09-09 (latest) — Travis (agent): the UI redesign is merged into `main`

**TL;DR:** `codex/ui-redesign` (two commits, built in the `/private/tmp/shazam-ui-redesign`
worktree off `1b1b0ed`) is now merged into `main` alongside the on-device skeleton-overlay work
that landed in parallel. Nine files were touched by both sides. Four conflicted textually; the
one that mattered was a file git merged *cleanly* and still broke.

**How the two sides overlapped**

The redesign branched from `1b1b0ed`, before `acf0246`/`60cb21c` moved overlay rendering onto the
phone (ADR 0018) and deleted `mocapWorker`. So the branch redesigned the same two screens whose
data flow `main` had just rewritten underneath it.

- `app/app/session.tsx` — conflicted. Took the redesign's whole render tree; `main`'s only change
  there was a comment correcting "mocapWorker writes extraction" to "submit-extraction writes it
  synchronously", so that comment is re-applied above the featured card.
- `app/app/index.tsx` — **merged clean and was wrong.** Both sides edited it, in different hunks,
  so git had nothing to complain about: `main`'s `savePendingStills` → `renderPhaseOverlays` →
  upload-a-PNG sequence and the redesign's studio layout, camera flip and framing guide all
  survived intact. What did not survive was the branch's own screen test.
- `app/test/screens.test.tsx` (new on the branch) mocks every module that reaches
  `expo-file-system`, because that package pulls in `expo-modules-core`, which needs a `__DEV__`
  global that jsdom does not have. `main` then added two more such imports to the screen -
  `../lib/overlayRender` and `../lib/pendingStills` - which the branch's test had no way to know
  about. Post-merge it failed with `ReferenceError: __DEV__ is not defined`, and its upload
  assertion still expected the pre-ADR-0018 behaviour (`file:///frame.jpg`, `image/jpeg`, plus a
  `submitAttempt` call that no longer exists).
- Fixed by mocking those two modules the way the file already mocks `upload` and
  `localVideoStorage`, and by asserting the real merged contract: `renderPhaseOverlays` is called
  with the attempt id, the pre-move still path and the detected side, and the PNG it returns is
  what gets uploaded. `resolvePass1Inputs` is stubbed to return the fallback map - the real
  function is unit-tested in `app/lib/pendingStills.test.ts`, and returning the fallback is
  exactly what it does when `savePendingStills` persisted nothing, which is the case this test
  sets up.
- `app/components/AttemptComparisonCard.tsx`, `app/components/ProcessingBar.tsx`,
  `app/app/_layout.tsx` — merged clean and correct. The redesign's visuals plus `main`'s
  `CalloutRenderer` mount and corrected pipeline comments. `_layout.tsx` keeps the redesign's
  `headerShown: false` on `/session`, since `StudioHeader` is the header now.
- `STATE.md`, `SESSION-NOTES.md`, `docs/session-notes-archive.md` — conflicted, resolved by hand.
  The branch's copy of the 2026-08-23 skill-registry-design entry was dropped: `main` had already
  rotated it into the archive, so keeping it would have duplicated it.

**What this means for you:** the app looks different from top to bottom - shared `StudioHeader`
navigation, a framed viewfinder with corner guides, a front/back camera button (disabled while
recording and without permission), an accessible `ProcessingBar` with a `progressbar` role, and a
phase grid that goes two-up on wide screens. Nothing about the data flow changed: on-device
extraction, pass-1/pass-2 overlay rendering, the 20-second clip cap and the coaching path are all
still `main`'s. If you had `app/` open, expect the theme tokens to have moved -
`colors.telestrator` is still there but the redesign's palette adds `accentSoft`, `improvedSoft`,
`onInk` and `mutedOnInk`, and `layout.wideBreakpoint` is the new responsive switch. Phone
rendering of both overlay passes is still device-unverified; a redesign does not change that.

**Verified after the merge:** `npm install` at the root, then `pipeline` 244, `app` 121,
`scripts` 83, `coach` 40, `supabase-client` 20, `api` 31, `workers` 10, `skill-registry` 32,
`reference-bands` 14 - all passing. `npx tsc --noEmit -p app/tsconfig.json` → exit 0.
`npm run check-state --workspace scripts` → ok.

Housekeeping: this entry and the redesign's own entry put the file at 17, so the two oldest
(2026-08-24 "final review of #11 steps 1-5" and 2026-08-23 "#11 steps 1-5 done") rotated into
`docs/session-notes-archive.md`. Nothing cut, only moved. The prepend anchor had drifted to the
middle of the file on `main`; it is back at the top.

---

## 2026-09-09 — Travis (agent): isolated app UI redesign

Redesigned Record and Sessions in the user-requested separate worktree,
`/private/tmp/shazam-ui-redesign`, on `codex/ui-redesign` from `1b1b0ed`.
The main checkout had active edits, so its attempted `git pull` refused;
nothing was stashed, overwritten, merged or pushed there.

The app now has shared studio navigation, a framed viewfinder, a compact phone
layout, readable capture controls, session history and larger frame comparisons.
Metrics pair the reference range with explicit “In range” / “Focus here” labels.
The underlying recording, 20-second clip limit, analysis, uploads and coaching
remain the existing flow. The camera releases on blur, and returning to Record
reuses its screen rather than stacking new recording routes.

Follow-up: Record now has a front/back camera button, disabled during capture
and without permission. Retake retains the camera choice. The guide asks for
the relevant body parts, including hands; analysis models remain unchanged.
At Travis's request, stopped the web Expo server on 8083. The phone Expo server
on 8084 and API on 8789 remain running; reload the phone demo for this change.

Real browser checks exposed two presentation problems: history thumbnails assumed
“setup”, and cross-skill review pointed to a picker hidden behind its modal.
Thumbnails now use the earliest detected phase. The modal loads its own matching
skill content, including a loading/error/retry state. No backend or native module
changes; the demo displays real records, including existing stub feedback.

**What this means for you:** this is now on `main` - see the merge entry above for how it
landed alongside the on-device overlay work.
Startup instructions and platform limits are in [app/README.md](app/README.md) - the port
numbers in it are whatever you pass to `expo start` / `api`, not fixed. No new native build
dependency. Do not treat browser review as proof of native capture or on-device extraction.

Verified: `npm test --workspace app` → 85 passed; `npx tsc --noEmit -p app/tsconfig.json`
→ clean; `npm test --workspace pipeline` → 237 passed;
`npm run check-state --workspace scripts` → ok; Expo web export succeeded. Browser review: desktop and 375/320-pixel layouts, live basketball/golf
history, filtering, skill selection and review modals. Independent review findings
were fixed. Native iPhone recording/extraction remains unverified this session.

Housekeeping: moved the oldest entry to the archive and restored the prepend
anchor above the newest entry; it had drifted halfway down this file.

---

## 2026-09-09 — Travis (agent): `render-frames` stops claiming success when it renders nothing

**TL;DR:** `scripts/renderExtractionStills.ts` skipped every reference clip whose video was not in
`scripts/downloads/`, then printed `Done. Reference stills cached in the rendered-frames bucket.`
and exited 0. Eleven of eleven clips skipped, zero stills uploaded, and the only thing the caller
saw was a success line. It now counts what actually happened, says both numbers, and exits 1 when
it did nothing. `scripts/downloadReferenceClips.ts` had the same shape and got the same fix.

**What changed**

- `scripts/runReport.ts` is new and tiny: a `RunTally` of `{ completed, skipped }`, `runExitCode`
  (the rule), and `formatRunSummary` (the closing line). It exists as a shared module rather than
  a copy in each script because the exit-code rule is the part worth unit-testing, and a
  `scripts/*.ts` entry point cannot be. `scripts/test/runReport.test.ts` covers it, 10 tests.
- Both scripts now increment a tally in their loop, close with e.g.
  `Rendered 11 extraction(s), skipped 0.`, and set `process.exitCode` from the tally.
  `process.exitCode` rather than `process.exit()` on purpose: `process.exit` can cut off buffered
  stdout, and the summary line is the whole point of the change.
- When the run accomplished nothing the line says so in words too:
  `Rendered 0 extraction(s), skipped 11. FAILED - nothing was rendered.` An exit code is invisible
  in scrollback and in a pasted log; the words are not.
- **A partial run still exits 0.** Having only one skill's clips present locally is a normal
  working state, and failing the whole run for it would make a non-zero exit too noisy to mean
  anything. The skip count in the summary is what keeps a partial run from hiding.
- `downloadReferenceClips.ts`'s "no rows for this skill" early return is untouched. It already
  said `nothing to download` rather than claiming success, so there was nothing dishonest to fix.
- Nothing about the rendering itself changed. `renderKeyFrameStills.ts`, `renderAnnotatedFrame.ts`
  and everything under `pipeline/` are byte-identical.

**How it was proven** (no test suite can cover an entry point, so these were real runs)

- Before the fix, all 11 basketball clips moved out of `scripts/downloads/`: 11 skip lines, the
  `Done.` line, `echo $?` → **0**. That is the defect, observed.
- After the fix, same state: `Rendered 0 extraction(s), skipped 11. FAILED - nothing was
  rendered.`, exit **1**.
- 10 of 11 present: `Rendered 10 extraction(s), skipped 1.`, exit **0**.
- All clips restored (`ls scripts/downloads/*.mp4 | wc -l` → 16; 11 basketball + 5 golf), then the
  real runs: basketball → `Rendered 11 extraction(s), skipped 0.`, 44 uploads, 0 skips, exit 0;
  golf → `Rendered 5 extraction(s), skipped 0.`, 20 uploads, 0 skips, exit 0. Both match the
  counts STATE.md had recorded for the last known-good run.
- `npx tsx downloadReferenceClips.ts golf-iron-swing` → `Downloaded 5 clip(s), skipped 0.`, exit 0.
- Gates: `pipeline` 244 passing, `scripts` 83 passing (was 73), `npm run check-state --workspace
  scripts` → ok.

**What this means for you:**

- If you have a script in `scripts/` that loops and `continue`s past items it cannot handle, it is
  probably lying about its exit code too. `runReport.ts` is three lines of wiring to fix it.
- A `render-frames` run that exits non-zero now means *nothing was rendered*, not "something was
  odd". Read the summary line for the split.
- I removed one stale row from STATE.md's Blocked list: `rlsIsolation.test.ts` was listed as
  needing `SUPABASE_PUBLISHABLE_KEY` in `scripts/.env`. That key is set now and those 12 tests
  pass. If you were counting on that row, it was out of date before this session.
- Nothing else changed. No schema change, no migration, no `app/` or `pipeline/` change.

---

---
