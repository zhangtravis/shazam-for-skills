# Session notes

Newest first. One entry per work session. Written for each other, not for Claude.
Plain language. If you use a term, use the real name of the thing.

---

## 2026-08-27 — Travis (agent): coach's basketball literals gone — golf produces real coaching

The plan named in ADR 0016 scope item 5 landed: `coach/src/contract.ts`'s hardcoded
`PHASE_ORDER`/`METRIC_INFO` tables are deleted. `SkillConfig`/`SkillContent` now carry
`phaseOrder` and `metrics` off the skill's own declaration, and `toCoachSkillConfig` is the one
converter from skill-registry's shape to coach's — so a fourth caller can't forget the fields the
way `app/lib/metricInfo.ts` used to drift as a hand-synced duplicate.

**Same behavior change everywhere: unknown phase or metric now throws instead of yielding empty
feedback.** `groupDiffByPhase` used to filter a diff against the basketball-literal phase order
and silently drop anything that didn't match — which is exactly how an ingested golf attempt
produced an empty `perPhaseFeedback` with no error at all. It now throws if the diff names a
phase the skill doesn't declare. `metricInfoFor` throws the same way on an undeclared metric.
Proved this actually would have caught the original bug: fed `groupDiffByPhase` a golf diff with
basketball's hardcoded phase order (`['setup','dip','release','followThrough']`) and it threw
`"diff contains phase \"address\", which is not in the skill's phaseOrder [...]"` — a different
failure mode than before (loud throw, not silent empty output), which is the point.

**What this means for you:** there are TWO production callers, and they differ in what they are
fed. Server-side, `coach/src/index.ts:35` is the only one, and all three `generateFeedback` callers
(workers/coachWorker.ts, devtools/review/server.ts, scripts/analyzeAttempt.ts) pass a
freshly-computed diff, never a stored one - `devtools/review` reads a stored diff only for
`inBandSummary`, which never calls `groupDiffByPhase`. **But the app has its own copy**
(`app/lib/metricInfo.ts`), called from `AttemptComparisonCard.tsx:86` with `attempt.diffs`, which
`api/src/routes/attempts.ts:93-118` reads straight out of stored `attempt_evaluations.diffs`. So the
app IS the stored-row replay path, and it is exactly where the band-freeze hazard below lands. `app/`
has no ErrorBoundary, so a throw there takes the whole session screen, not just the one card.

**The real hazard is upstream, in `alignAndDiff` (`pipeline/src/diff.ts:89`), not in
`groupDiffByPhase` at all.** Each `MetricDiff.phase` comes from `band.phase` - the stored
`reference_bands.metrics` row, frozen at band-build time. Nothing revalidates a band against the
current skill file. Rename or drop a phase in a skill file after its band already exists, and every
subsequent attempt for that skill throws inside `coachWorker` (the diff still carries the old phase
name) and lands in `processing_status='error'` - not a mismatched-diff edge case, a normal-looking
skill-file edit that quietly breaks every future attempt until someone rebuilds the band. If you
edit a skill file's `phases`/`phaseOrder` after its reference band exists, rebuild the band in the
same change.

`npm test --workspace coach` → 24 passing (22 before, +2 new: `golfCoaching.test.ts` asserts
golf's 5 real metrics group into 3 non-empty phases — `finish` correctly has none, that's not the
bug — and that fallback coaching text names golf's actual metric labels). Basketball's coaching
output is unchanged; no test assertions there moved. Not done: an actual attempt through the live
app — `app/` binary is still blocked (see STATE.md § Blocked), so this is coach-layer-verified
only, not end-to-end-app-verified.

---

## 2026-08-26 — Travis (agent): skill registry #11 steps 6-8, golf authored (NOT ingested)

Ten tasks, all on `main`, `5498953..HEAD`. Golf is a real skill now. Its reference band is not.

**The two entrypoints finally take a skill.** `analyzeAttempt` and `analyzeReferenceClip` had no
skill parameter — the leftover that blocked every non-basketball skill. They take an optional one
now, and api/app/scripts pass it. Widening them immediately exposed a live bug: `analyzeAttempt`
passed a hardcoded `'wristYImage'` to `checkReleaseIsRaise`, but the real basketball skill file
declares that signal as `wristY`, and that function *throws* on a missing key. Every real attempt
would have 500'd. Neither test suite could see it — `analyzeAttempt.test.ts` never passed a 4th
argument, and `api/test/attempts.test.ts` `vi.mock`s `pipeline` out entirely. The arm-raise check is
now opt-in per skill via `validity.armRaiseSignal`; a skill that omits it doesn't get the gate, which
is right, because "we didn't see your shooting arm rise into a release" is basketball semantics.

**Golf needed two new phase strategies, and the reason matters.** A global extremum is NOT a usable
anchor for golf. Hand height (up-positive) has two maxima (top, finish) and two minima (address, impact), and
which of each pair is more extreme is not stable across golfers — measured over five real
down-the-line clips, top and finish separate by as little as 0.014 normalized units and **invert
outright** on one clip. Any anchor comparing two extrema's magnitudes is a coin flip. So golf
anchors on `initial_plateau` (the still period at the start) and walks forward with
`nearest_local_extremum_forward`. That resolves all 8 phase frames on both committed fixtures to
within 0 frames of hand-read ground truth.

**`SMOOTHING_WINDOW = 9` is basketball's number, not a universal one.** It was sized for a ~1.7s free
throw at 24fps. On golf it mislocates phases on 3 of 4 clips — at window 9 one clip collapses
address/top/impact onto frames 216/217/220. Measured sweep: 9 → 1/4 correct, 13 → 1/4, 17 → 3/4,
21/25/31/41 → 4/4. It is now a declarable strategy param defaulting to 9; golf declares 25.

**Also new, and reusable:** two-phase displacement metrics (`baselinePhase`/`normalizeBy`) for
"how far did this landmark move between phase A and B"; `holdFrom`, replacing a hardcoded
`phases.release` that would have crashed any skill without a release phase; `bilateral_symmetric`
laterality with a `not_applicable` margin basis, for skills that measure only centre-line landmarks.

**`finishHold` was deliberately dropped** from golf's metric set. It needs hold semantics on an
up-positive signal and there is no ground truth to tune `dropMargin` against. The machinery
(`holdFrom`/`holdDirection`) exists, so adding it later is a JSON edit.

**The mixed-view band warning is advisory and you should not trust it.** It fires when a band pools
clips across camera classifications, which is a real hazard — but `canonical_yaw_degrees` is a
whole-clip average of the shoulder vector, and a golf swing rotates ~350°. On a real clip the
address frame reads perfectly sagittal while the whole-clip average reads coronal. The warning says
so in its own text. **`rebuildReferenceBand` now takes an optional `referenceView` in
`RebuildOptions`** — if you call it directly, note the signature changed. When you pass the
skill's declared view it also warns when the clips' majority classification disagrees with the
declaration, not just when clips disagree with each other; the unanimous-misclassification case
used to pass silently. A null `canonical_yaw_degrees` is now its own excluded bucket rather than
being read as 0 (coronal). Per-phase classification is the real fix and is #40's territory; no issue is
open for it yet.

**Separately, two bugs in the Mac reference harness.** It hardcoded `DEFAULT_FPS = 24.0`, correct
while every clip came from Flow at 24fps — the first 30fps YouTube clip made it report 24 for a clip
everything else agrees is 30. Landmarks were unaffected (mean divergence vs Python 0.0018
normalized) which is exactly what kept it quiet, but fps feeds `frameTimestampMs`, every `unit: "s"`
metric and `fixed_offset_after`. It now probes `AVAssetTrack.nominalFrameRate` and throws rather
than defaulting. And `iosExtraction.ts` built with `-destination ...,id=<udid>`, which xcodebuild
refuses when its bundled SDK is newer than any installed Simulator runtime (Xcode 16.2 / iOS 18.2
SDK, only 17.2 installed) — it names the OS explicitly now.

### What this means for you

- **Nothing you own broke.** Basketball's output is byte-identical throughout; the golden fixture and
  both protected `keyEvents` test files are untouched. `pipeline` is 235 green.
- **For tennis (#22), the vocabulary is bigger than it was.** A serve is plausibly
  `initial_plateau` → forward walks, same shape as golf. Two limits you will hit that golf did not:
  measurements see exactly one frame (no velocity/derivative signals are expressible), and laterality
  is either "one dominant limb" or "no side" — there is no way to say the tossing arm and the racket
  arm do different jobs. ADR 0016 names these and two others explicitly.
- **If you re-derive a band, you may see a new warning.** It is advisory; see above.
- **Golf is ingested — 5/5 clips, band from 5 (meets the floor).** iOS-extracted phases match the
  Python analysis within 1-5 frames on every clip, including the slow-motion one. Two things cost
  real time getting there, both worth knowing before you ingest tennis:
  - **Run it from `scripts/`**, not the repo root — `npm run ingest-references-ios` doesn't resolve
    from root. `cd scripts && npx tsx ingestReferencesIOS.ts <skill> [--reextract]`.
  - **Xcode 16.2 ships an iOS 18.2 SDK but no matching simulator runtime**, and with only an older
    runtime installed `xcodebuild` resolves destinations *intermittently* — 4 of 5 clips failed the
    first pass, 2 the next. `xcodebuild -downloadPlatform iOS` (installs 18.3, several GB) fixes it
    permanently; before that `-showdestinations` listed nothing eligible, after it lists everything.
  - **A clip that uploaded but failed extraction is skipped forever.** `ingestReferencesIOS.ts:125`
    treats an existing `video_clips` row as "already ingested" and archives the clip — but upload and
    extraction are separate steps, so a partial failure leaves an orphaned row, no `pose_extraction`,
    and the clip moved out of the inbox. Recover by moving it back from `reference-archive/` and
    passing `--reextract`. The real fix is to key that check on a `pose_extractions` row instead.
  - The mixed-view warning fires on golf (2 clips read coronal, 3 sagittal) and is a **false alarm**:
    `rory-0s-7s` reads -32.0° averaged over the clip but -98.13° at the address frame, i.e. sagittal.
    That is the #40 artifact, not a screening failure. Confirm by eye, per the warning's own text.

Keep entries short enough to read in under a minute. If an entry needs more than that,
the detail belongs in `docs/` and the entry should link to it.

**The section that matters most is "What this means for you."** Everything else can be
reconstructed from `git log`. That part cannot.

For "what is true right now" rather than "what changed", read `STATE.md` instead.

<!-- PREPEND NEW ENTRIES DIRECTLY BELOW THIS LINE -->

## 2026-08-24 — Travis via agent (final review of #11 steps 1-5: two Critical bugs found and fixed)

**TL;DR:** A whole-branch review of all 10 commits found **two Critical defects the per-task
reviews could not see**, because each of those only ever looked at one task's diff. Both are
fixed (`959f01f`). If you pulled anything between yesterday and now, pull again.

**What was broken, and why it was invisible**

1. **A validity gate was silently passing everything.** `checkReleaseIsRaise` compared
   `values.wristYImage`, but the real skill file names that signal `wristY`. Since the
   `devtools/review` runner started passing skill-driven features, both sides were `undefined`,
   and `undefined >= undefined` is `false` - so the check returned "valid" for every clip,
   including ones it should reject. Proven by inverting its arguments: the case that *must*
   fail passed.
   **The root cause generalises and is worth internalising:** replacing named `FrameFeatures`
   fields with `values: Record<string, number>` turned what used to be a TS2339 compile error
   into a silent runtime `undefined`. We have no `noUncheckedIndexedAccess`. Any code reading a
   signal by name can now miss silently. It now takes the signal name as a parameter and throws
   if the key is absent.

2. **The drift guard between the skill file and the in-code defaults had quietly expired.** The
   `PROTECTED_TEST_DEFAULT_*` tables are hand copies of `content/skills/basketball-free-throw.json`.
   An assertion pinning them together was added earlier, then removed when the constants were
   renamed - so at branch head you could set `seconds: 0.31` **and** corrupt two tolerance blocks
   and still get 180/180 green. Three structural `toEqual` assertions are back, and both
   mutations were re-run to confirm they now fail.

**Also fixed:** every stale pointer to the deleted `content/skills.json` in `README.md`,
`docs/AGENT-ONBOARDING.md`, `docs/ARCHITECTURE.md`, `docs/PIPELINE.md` and a runtime error string
in `pipeline/src/diff.ts`. Several of those needed rewriting, not repointing - the old top-level
`metricTolerances` block does not exist in any form now; tolerances live per-metric inside
`metrics[]`.

**What this means for you:** if you are starting a session cold, the docs `CLAUDE.md` sends you
to are accurate again - before this they pointed at a file this branch deleted. If you are
writing tennis, read the honest scope note below before assuming a skill file is enough.

**Honest scope, unchanged by this fix wave:** authoring a skill JSON is roughly 20% of adding a
sport. `validateSkill` checks four things and will happily accept `estimator: "kangaroo"`, a
nonsense `laterality` block, and a `phaseOrder` naming phases that do not exist. `phaseOrder` and
`alignmentSignal` have **zero production readers** - phase order is hardcoded in nine modules
across `coach`, `app`, `api`, `workers`, `devtools` and `scripts`. `computePhaseMetrics` hardcodes
`phases.release` for any `unit: 's'` metric. And `analyzeAttempt`/`analyzeReferenceClip` still take
no skill at all, so a skill-file edit does not reach a live attempt. Those are the first things
the next slice should fix, before anyone writes a second skill file.

**Verified:** `npm test --workspace pipeline` 186 pass / 23 files (was 180 - the 6 new tests are
the two fixes above) - `npm run check-state --workspace scripts` ok - golden oracle 9/9 with its
frozen fixture untouched across all 11 commits.

## 2026-08-23 — Travis via agent (skill-registry #11 steps 1-5 done: deleted `content/skills.json`, killed the LEGACY_DEFAULT_* shim)

**TL;DR:** This closes out the plan Tasks 1-6 started. Every real caller now loads the skill
through `skill-registry` instead of reading `content/skills.json` directly, and that file is
gone (`git rm`'d). The `LEGACY_DEFAULT_*` constants Task 5 left behind (no scheduled removal,
flagged in review as an unguarded second source of truth) are also gone by name - though not
entirely in substance, see below. Basketball's output is still byte-identical: the golden oracle
(9/9) stayed green through every step, including right after the constants were deleted.

**What changed**

- **10 remaining `content/skills.json` readers migrated**, then the file deleted:
  `pipeline/test/lateralityDeclarations.test.ts` (points at
  `content/skills/basketball-free-throw.json` now, still plain `fs` - `pipeline/` stays pure),
  `devtools/review/server.ts`, `api/src/routes/attempts.ts`, and six `scripts/` files
  (`rebuildBand.ts`, `extractReferencePoses.ts`, `ingestReferences.ts`, `analyzeAttempt.ts`,
  `rnBridgeCompare.ts`, `deviceConsistencyCompare.ts`). Most just needed `.laterality`; a few
  (`rebuildBand.ts`, `extractReferencePoses.ts`, `ingestReferences.ts`) needed the old top-level
  `metricTolerances` block rebuilt from `skill.metrics.map(m => [m.name, m.tolerance])` - same
  derivation Task 6 already used in `ingestReferencesIOS.ts`.
- **The 5 no-skill call sites** (`devtools/review/stages.ts` + 4 `scripts/` device-parity tools)
  now pass `loadSkill('basketball-free-throw')` explicitly instead of relying on a default.
- **`LEGACY_DEFAULT_PHASES`/`LEGACY_DEFAULT_FRAME_SIGNALS`/`LEGACY_DEFAULT_METRICS` renamed to
  `PROTECTED_TEST_DEFAULT_*` and kept, not deleted** - see "The one thing I didn't do" below.
- **`deriveRenderableClip` (pipeline/src/renderable.ts) gained an optional third `skill` param.**
  Additive only (omitted, behaves exactly as before) - needed because 4 of the 5 no-skill call
  sites go through it rather than calling `extractFeatureSeries`/`detectPhases` directly, and
  passing a skill to `computePhaseMetrics` alone (without also threading it into feature
  extraction) would have silently looked up the wrong signal key (a real skill names it `wristY`;
  the old default names it `wristYImage`).

**The one thing I didn't do: `analyzeAttempt.ts`/`analyzeReferenceClip.ts` still don't take a
skill at all.** Both (pipeline/src, the real production entrypoints workers/api/scripts all
call) still hit the same `PROTECTED_TEST_DEFAULT_*` fallback internally, same as before this
task. This was flagged once already, by Task 5 itself ("to be deleted once
renderable/analyzeAttempt/analyzeReferenceClip pass a real skill") and my brief's 5 named call
sites never included these two, so I left them alone rather than widening scope unbidden.
Concretely: a real user attempt today is still analyzed against the hardcoded pre-Task-5
defaults, not `content/skills/basketball-free-throw.json` - they happen to currently agree
(that's what the golden oracle proves), but nothing enforces that they keep agreeing if someone
edits the skill file without also editing the default. Filing this as the natural next slice of
#11 rather than fixing it here.

**What this means for you:** nothing breaks. If you're about to touch `analyzeAttempt.ts`,
`analyzeReferenceClip.ts`, or `renderable.ts`, know that the "current skill" path and the
"default" path are still two different things under the hood for those three - read this
entry's "one thing I didn't do" before assuming a skill-file edit reaches live attempts. Every
other file in the repo that used to read `content/skills.json` now goes through `loadSkill`.

**Verified:** full green suite (`pipeline` 180, `skill-registry` 10, `coach` 18,
`supabase-client` 7, `reference-bands` 7, `api` 19, `workers` 16, `scripts` 31, `app` 12) run
BOTH with `content/skills.json` still present and again after deleting it - not just "tests pass
after deletion" (which only proves nothing reads a file that no longer exists), but "every
suite still passed with the old file sitting right there, unread." `npm run check-state
--workspace scripts` ok.

## 2026-08-23 — Travis (skill-registry design for #11, grounded against real golf clips)

**TL;DR:** Approved design for #11 (skills as data) is now in
`docs/superpowers/specs/2026-08-23-skill-registry-design.md`. **It is a design, not code — nothing
is implemented.** Richard: if you're doing tennis, read it before building, because steps 1-5 of
its sequencing are the part tennis and golf share, and they need no footage at all.

**The decisions that matter**

- Metrics stop being a closed TypeScript union and become **data**: a skill declares each metric by
  selecting and parameterising a named function from a fixed measurement library in `pipeline/`.
  Adding a sport is JSON; adding a *kind of* measurement is one tested library function.
- Phases likewise, via the four strategies #11 names. These must be **extracted** from
  `keyEvents.ts`, never reimplemented from its comments — that file's smoothing-window reasoning
  was paid for in debugging. `keyEvents.test.ts` and `keyEventsSmoothingBoundary.test.ts` stay
  unedited as the proof.
- `content/skills.json` becomes `content/skills/<id>.json`, one file per skill, so two people
  editing two sports never conflict.
- **No DB migration.** No metric name appears anywhere in `supabase/migrations/`.
- Basketball output must stay byte-identical. That is the regression oracle for the whole refactor.

**Findings from real clips that probably hit tennis too**

Three golf clips were extracted and measured, and two of these are not golf-specific:

1. **`computeCameraOrientation` is invalid for a sport that rotates.** It averages the shoulder
   vector over every frame, justified in its own docstring by free throws having little yaw
   rotation. A golf swing rotates ~356 deg, so the average is meaningless and one clip classified
   CORONAL whole-clip but SAGITTAL at address. **A tennis serve rotates too** — classify view at
   the setup/address phase, not whole-clip. `canonical_yaw_degrees` inherits this.
2. **Duration metrics die on broadcast footage.** Reference clips ran at ~1x, ~4x and ~12x slow
   motion. Anything measured in seconds compares video-time to wall-time. Golf drops its hold
   metric entirely; a tennis equivalent would have the same problem.
3. Side-on views occlude the lead limbs badly (lead wrist visibility 0.34-0.64), while nose,
   shoulders and hips track at ~1.00. Build metrics on the torso, not the limbs, for side views.
4. A reference clip must contain **exactly one attempt, including the setup phase**. Two of three
   candidate clips failed this and it is invisible until you measure.

**What this means for you:** nothing you have already built breaks — this is design only. But if
you are about to write per-sport TypeScript for tennis, that is the thing #11 exists to prevent,
so the spec is worth twenty minutes first. Finding 1 is the one most likely to bite you directly.

**Verified:** `npm test --workspace pipeline` 143 pass / 19 files ·
`npm run check-state --workspace scripts` ok.

## 2026-08-23 — Travis (harvest tool was downloading AV1; now pinned to H.264)

**TL;DR:** Set up the `youtube-harvest` venv, downloaded one golf video by URL to clip by hand,
and the file came back AV1. Traced it to the format selector in `harvestYoutubeClips.ts` and
fixed it. Not a criticism of the harvest tool - it does what it says, and the manifest work is
solid. This is one flag that was easy to miss.

**What changed**

- New `scripts/harvestFormat.ts` holds the yt-dlp format selector, now with `[vcodec^=avc1]`.
  `ext=mp4` only constrains the container; YouTube ships AV1 inside mp4 (formats 398/399) at a
  smaller size, so yt-dlp ranked it first and we got AV1 every time.
- The selector still ends in a bare `/b`. Making H.264 mandatory would abort a search partway
  through on a video with no H.264 rendition, which is worse than the bug. So the last resort can
  still produce AV1 - and `harvestYoutubeClips.ts` now prints a loud WARNING naming any such file
  plus the ffmpeg re-encode line, instead of letting it pass unremarked.
- `manifest.json` entries gained a `vcodec` field, so a stray AV1 clip stays traceable later.
- New `scripts/test/harvestFormat.test.ts` (6 tests). It runs the real yt-dlp offline via
  `--load-info-json` against a committed fixture of genuine YouTube format metadata, so it proves
  the selector picks avc1 *and* pins the old behaviour: drop the predicate and the "would have
  been AV1" test goes red. No network.

**Why it matters:** pose extraction decodes through AVFoundation on-device (ADR 0015), which does
not reliably decode AV1. A harvested clip would look completely fine on disk and then fail a
whole stage later, a long way from the flag that caused it.

**What this means for you:** if you harvested anything before this, check it -
`ffprobe -v error -select_streams v:0 -show_entries stream=codec_name <file>`. If it says `av01`,
re-download or re-encode; nothing already in `reference-inbox/` is affected unless it came from
the harvester. Otherwise nothing changes about how you run the tool - same command, same output
folder. Re-run `npm run harvest-youtube` and you now get H.264.

**Verified:** `npm test --workspace pipeline` 143 pass / 19 files · `npm test --workspace scripts`
31 pass / 3 files · `npm run check-state --workspace scripts` ok.

**Still open, unchanged by me:** #36 stages 2-5, and there is still no `tennis-serve` entry in
`content/skills.json` (#22). The golf clip I downloaded is mine to clip by hand and is not going
anywhere near `reference-inbox/` - there is no golf skill defined either.

**Housekeeping:** adding this entry pushed `SESSION-NOTES.md` to 16 entries and `STATE.md` to 61
non-blank lines, both one over the caps `scripts/checkState.ts` enforces. So the 2026-08-05 entry
(laterality margin fix #42) rotated into `docs/session-notes-archive.md`, and I tightened the
tennis bullet in `STATE.md` to fit. Nothing of yours was cut, only moved.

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
