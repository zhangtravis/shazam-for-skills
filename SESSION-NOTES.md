# Session notes

Newest first. One entry per work session. Written for each other, not for Claude.
Plain language. If you use a term, use the real name of the thing.

---

## 2026-09-09 (latest) — Travis (agent): `render-frames` stops claiming success when it renders nothing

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

## 2026-09-08 — Travis (agent): the phone draws its own skeleton overlays now (#44)

**TL;DR:** The round trip ADR 0017 was managing is gone, not patched. The app no longer uploads
raw attempt stills for a worker to draw on - it draws both overlay passes itself and uploads
finished PNGs straight to `rendered-frames`. `mocapWorker.ts`, the render round trip, and the
`attempt-stills` bucket are deleted from the codebase (recoverable from `f7f4229` if ever needed).
See [ADR 0018](docs/decisions/0018-on-device-overlay-rendering.md) for the full reasoning.

**What changed**

- `pipeline/src/overlay.ts` is new: pure geometry, no filesystem, no canvas. It decides what to
  draw and hands back a renderer-agnostic plan. Two dumb rasterizers consume it -
  `scripts/renderAnnotatedFrame.ts` (node-canvas, Mac, reference clips) and
  `app/modules/pose-extractor/ios/OverlayRenderer.swift` (CoreGraphics, phone, attempts). Neither
  decides any geometry of its own, so they cannot drift apart.
- **Draw order changed on both rasterizers identically:** it used to interleave dim/confident
  strokes and dots, so a confident stroke could draw over a dim joint's dot. Re-rendered stills
  now always draw all strokes, then all dots, then the callout circle - joint dots sit on top,
  every time. If a re-rendered still looks slightly different from an old one you remember, this
  is why, not a bug.
- Pass 2's inputs (the four raw JPEGs + key-frame landmarks) now live on-device at
  `Paths.document/pending-stills/<attemptId>/` until the flaw-callout pass renders successfully.
  `app/components/CalloutRenderer.tsx`, mounted in `_layout.tsx`, watches the live attempt and
  also sweeps anything left pending from a previous launch.
- Deleted: `workers/src/mocapWorker.ts` + its test, `coachWorker`'s render pass and its
  `downloadRawStills` retry, `POST /v1/attempts/:id/submit`, the `render_stills_jobs` queue, the
  `attempt-stills` bucket, `ATTEMPT_STILLS_BUCKET`/`attemptStillPath`. Migration `0011` drops the
  policy/function/queue; `scripts/dropAttemptStillsBucket.ts` drops the bucket itself through the
  Storage API (raw SQL can't touch the S3 bytes).
- [ADR 0017](docs/decisions/0017-no-worker-deletes-raw-attempt-stills.md) is superseded - there's
  no bucket left for the race it was managing to happen in.

**What this means for you:**

- **If you have a `mocap-worker` process running, stop it.** Its queue (`render_stills_jobs`) no
  longer exists in the codebase; once migration `0011` is applied, the queue itself will be gone
  too and a running worker will just error on every poll.
- **Migration `0011` has NOT been applied yet, and `scripts/dropAttemptStillsBucket.ts` has NOT
  been run.** Both are needs-human steps - apply the migration, then run the script (that order;
  the script assumes the policy/function are already gone). Until you do, the app will work fine
  against a project that still has the old bucket/queue sitting around unused - they're just dead
  weight, not a blocker - but the code no longer references them, so a NEW project (or someone
  else's) needs the migration applied before extraction round-trips will resolve cleanly.
- Nothing on a device has actually been verified - the Swift rasterizer typechecks but has never
  drawn a pixel. See `STATE.md`'s "Blocked" section.

**Verified:** `pipeline` 244, `skill-registry` 32, `reference-bands` 14, `scripts` 73, `coach` 40,
`supabase-client` 20, `api` 31, `workers` 10, `app` 73, all passing. `npm run check-state
--workspace scripts` → ok. `npx tsc --noEmit -p app/tsconfig.json` → clean. Not verified: anything
on a device or Simulator.

**Housekeeping:** this entry pushed `SESSION-NOTES.md` back up against its 15-entry cap, so the
oldest entry (2026-08-23, "harvest tool was downloading AV1") rotated into
`docs/session-notes-archive.md`. Nothing cut, only moved.

---

## 2026-09-05 — Travis (agent): coachWorker was deleting the stills mocapWorker needed

Both workers were logging `Object not found` for every phase of a golf attempt, and the attempt
finished with no stills at all.

**The two workers were fighting over the same four JPEGs, and one of them deletes.**

- `render_stills_jobs` (mocapWorker) is enqueued by `POST /v1/attempts/:id/submit` — after the
  phone's four PUTs resolve.
- `evaluate_jobs` (coachWorker) is enqueued by `POST /v1/attempts/:id/submit-extraction` — the
  route that *hands the app the upload URLs*. It is queued before the phone uploads a byte.

coachWorker then deleted all four raw stills once it marked the attempt complete. From the pgmq
archive tables for clip `0163728f`:

| time (UTC) | event |
|---|---|
| 01:10:37.742 | `evaluate_jobs` enqueued |
| 01:10:39.874 | `render_stills_jobs` enqueued — so all four stills had uploaded by now |
| 01:10:40.860 | coachWorker finished and deleted all four |
| 01:10:42.912 | mocapWorker ran, empty prefix, rendered nothing |

**This got worse the faster coaching ran.** The 2026-09-01 and 2026-09-02 attempts rendered fine
only because a real Claude call took 11s and mocapWorker slipped in first. `COACH_STUB=1` cuts
coaching to 3s, so the stub breaks it every time — the stub did not cause the bug, it exposed one
that had been there since ADR 0015.

The same ordering also means **coachWorker's pass-2 flaw-callout render has never once had a still
to draw on**, on any attempt ever processed. Invisible, because a phase with no still is
legitimately skipped — a total miss looked identical to a clip with no detected key frames.

Fixed ([ADR 0017](docs/decisions/0017-no-worker-deletes-raw-attempt-stills.md)):

- **coachWorker no longer deletes raw stills.** Neither worker can see whether the other has run,
  so neither may delete. Cleanup moves to a sweep — **issue #43**, not built.
- **coachWorker waits for the stills** instead of assuming them: `downloadRawStills` retries each
  phase for up to 30s, 1s apart. It overlaps the Claude call (the promise is started before
  `generateFeedback`), so a healthy attempt pays nothing and the worst case stays inside the 60s
  visibility timeout.
- mocapWorker untouched — its job is only queued once the uploads are done.

Also: the session screen now renders the processing bar **above** the skill picker, so an arriving
user sees "is it working?" answered before anything else (`app/app/session.tsx`).

**What this means for you:** if you have a worker running, restart it — an old coachWorker process
will keep deleting stills out from under the new one. `attempt-stills` now grows unbounded (about
four small JPEGs an attempt) until #43 lands; that is deliberate, not an oversight. And if you
have ever wondered why the flaw-callout arrows never showed up on an attempt still, this is why —
though whether they show up *now* is unverified, since it needs a real device run.

Verified: `npm test --workspace workers` → 19 passed (two new tests: never deletes, and a still
that arrives late is still picked up), `npm test --workspace pipeline` → 237, `npm test
--workspace app` → 47, `npm run check-state --workspace scripts`. Not verified: anything on a
phone.

**Housekeeping:** this entry pushed the file to 16 entries and `STATE.md` past 60 non-blank lines,
so Richard's 2026-08-23 entry (#39 self-grading guard) rotated into `docs/session-notes-archive.md`
and some older `STATE.md` bullets got tightened. Nothing cut, only moved.

---

## 2026-09-01 — Travis (agent): the history list is 9 round trips now, flat

Follow-on from the statement-timeout fix below, which stopped the 500 but left
`GET /v1/attempts?skill=…&limit=50` at ~4s and **176 Supabase round trips for 21 attempts**.

Now **9 round trips, 1.3s — and the same 9 whether one attempt comes back or thirty.**

| | before | after |
|---|---|---|
| golf (6 attempts) | 2752ms | **1166ms** |
| basketball (21 attempts) | 4064ms, 176 trips | **1290ms, 9 trips** |

Three separate N+1s, all gone:

1. **110 `createSignedUrl` calls** — one per still, five per attempt. Supabase Storage has a plural
   `createSignedUrls`, which signs every path in one request and, verified against real storage,
   reports a missing object **per item** rather than failing the whole call. That last part is what
   made batching safe: an undetected key frame has no rendered still, and "Not detected" has to stay
   a normal outcome rather than becoming a 500. `stillUrlsFor` is now a one-item wrapper over
   `stillUrlsForMany`, so the batched and single paths cannot drift.
2. **21 `getPoseExtractionSummaryById` calls** — fetching an extraction *purely to read its
   `clip_id`*, which the list query's own join already returned. `listAttemptEvaluationsForSkill`
   now surfaces `clipId` on each row (`AttemptEvaluationWithClip`) and the lookups are gone
   entirely, not batched.
3. **21 clip + 21 extraction lookups** — `getVideoClipsByIds` and
   `getLatestPoseExtractionSummariesForClips`, one query each. The latter dedupes newest-per-clip
   client-side, same as `getLatestPoseExtractionsForSkill` already did, and can afford to fetch
   every row because the summary projection excludes `landmarks`.

`buildAttemptView` split into a fetching half and a pure `assembleAttemptView`, so the list builds
rows from batched data and the single-attempt route from individual reads, with one definition of
what an attempt row IS.

**Verified two ways.** A call-count test (`costs a bounded number of round trips no matter how many
attempts come back`) asserts 1 attempt and 30 issue identical call counts, and zero per-attempt
lookups — a count assertion, not a timing one, because timing against mocks measures nothing and
timing against Supabase flakes. And against the real database, every still every attempt reports
was cross-checked one-by-one against storage: **84 objects, 0 mismatches.**

**What this means for you:** if you add a field to an attempt row, add it in
`assembleAttemptView` — both endpoints go through it. If you need a new per-attempt lookup in the
list, batch it, or the round-trip test fails, which is the point of it.

Verified: `pipeline` 237, `api` 29 (+1), `supabase-client` 18 (+6), `workers` 18, `app` 47,
`scripts` 43, `coach` 40, `skill-registry` 32, `reference-bands` 14. `tsc` clean across `api`
(bar the pre-existing `attempts.test.ts:13`), `supabase-client`, `workers`, `app`, `devtools/review`.

---

## 2026-09-01 — Travis (agent): the history list 500'd on a Postgres statement timeout

`GET /v1/attempts?skill=golf-iron-swing&limit=50` died with
`getLatestPoseExtraction: canceling statement due to statement timeout`.

**Not a missing index** — `pose_extractions_clip_id_idx (clip_id, created_at desc)` has existed
since `0001_schema.sql`. It was `select('*')`. `pose_extractions.landmarks` is every frame's raw
image+world coordinates, and Postgres TOASTs it out of line, so the row is cheap to FIND and
expensive to RETURN. Measured on a real 600-frame row:

```
select *     -> 2.73 MB landmarks, 957ms
summary cols -> 0.6 KB,            177ms
```

The list endpoint fetched that full row **twice per attempt** (`getPoseExtractionById` for its
`clip_id`, then `getLatestPoseExtraction` inside `buildAttemptView`) and read `landmarks`
**zero times** — `AttemptView` only ever uses id/fps/side/key_frames/features/yaw.

`SupabaseStore` now has `getLatestPoseExtractionSummary` / `getPoseExtractionSummaryById`,
selecting `POSE_EXTRACTION_SUMMARY_COLUMNS` (everything but `landmarks`), returning a distinct
`PoseExtractionSummary` type so a caller that needs landmarks cannot be handed one by accident.
All four `api/` read paths use them. **The full-row reads stay** — `mocapWorker` and `coachWorker`
draw skeleton overlays and genuinely need every frame.

Verified on the real database: that exact URL is `200 in 2752ms` for golf and `200 in 4064ms` for
basketball's 21 attempts, where both were 500s.

**Still slow, and worth knowing before you hit it.** 21 attempts costs **176 Supabase round
trips** — 110 of them `createSignedUrl` (one per still, five per attempt), plus 64 row lookups
from an N+1 in the list route. It scales linearly, and `session.tsx`'s "Recent" filter calls this
once PER SKILL. The fix is batching: Supabase Storage has a plural `createSignedUrls` that would
collapse 110 calls into ~2, and the row lookups would collapse with `.in(...)`. Not done here —
it changes `SupabaseStore`'s surface and the reported bug was the 500.

**A wrong guess worth recording:** I assumed `videoUrl` was dead weight for attempts, since ADR
0015 means an attempt video never uploads. It isn't — **10 of 21 attempts have a real video**,
uploaded before ADR 0015 landed. Don't remove that call.

Verified: `pipeline` 237, `api` 28, `supabase-client` 12 (+5), `workers` 18, `app` 47,
`scripts` 43, `tsc -p supabase-client` clean.

---

## 2026-09-01 (later) — Travis (agent): empty COACH panels, and stills cropped to a third

Two bugs off one screenshot of a real golf attempt on the phone. Unrelated causes, both the same
family as everything else in this repo: something fitted to basketball that nobody re-checked.

**1. Every COACH panel read "Not detected" for golf.** `api/src/media.ts` signs
`rendered-frames/<skill>/<extractionId>/<phase>.png` from the primary reference clip's LATEST
extraction. Golf's five reference clips have one extraction each and **none of them had stills**.
The bucket did contain five golf folders with correct `address/top/impact/finish.png` — orphans,
keyed to extraction ids that no longer exist in `pose_extractions`.

Cause: **neither ingest script ever rendered reference stills.** It was a separate manual step
(`npm run render-frames`), run for basketball back when ingestion was `download-references` →
`extract-references` → `render-frames`, and never run for golf. So golf ingested, banded and
analyzed perfectly and was still unrenderable, which is about the least visible way this could
have failed.

Fixed in two places. The data: `download-references golf-iron-swing` then
`render-frames golf-iron-swing`, 4 stills × 5 clips uploaded, verified through the real route —
`GET /v1/attempts/<golf attempt>` now returns four COACH urls where it returned four nulls. The
cause: `scripts/referenceStills.ts` (new) caches stills as part of BOTH ingest paths, next to the
extraction row that keys them, before the clip is archived. It never throws — the extraction row
is already written and re-ingesting is a full Simulator cycle per clip, so it warns and names
`render-frames` as the recovery.

**2. Stills were cropped to ~32% of their width.** `AttemptComparisonCard` hardcoded
`aspectRatio: 9/16` with `contentFit="cover"`. Measured, that constant is exactly basketball's
reference clips (**720x1280**, 0.563) and exactly wrong for golf's (**1280x720**, 1.778):
`0.5625 / 1.778 = 32%` of a landscape frame's width survives. The club, the hands and half the
swing were cropped out of every golf still.

Stills now size to the footage — `app/lib/stillAspect.ts` reads each image's real dimensions on
load, both stills in a pair share one aspect taken from the athlete's own clip so they don't go
ragged, and `contentFit` is `contain` regardless: a coaching still that crops the athlete's feet
out of frame is worse than one with a letterbox.

**What this means for you:** if you ingest a skill from now on, its COACH stills come with it —
nothing extra to run. If you have a skill ingested BEFORE this, it needs `download-references` +
`render-frames` once. And if you add a UI surface that shows stills, do not assume an aspect:
reference clips are portrait for basketball and landscape for golf, and both are correct.

Verified: `pipeline` 237, `api` 28, `app` 47 (+3), `scripts` 43 (+3), `check-state` ok, `tsc -p app`
clean. `tsc -p scripts` errors are confined to `verifyRotationHandling.ts` (pre-existing, `5279a`).
The COACH-still fix is verified against real storage through the real route; the crop fix is
unit-verified only, since no agent here can render a screen.

---

## 2026-09-01 (later) — Travis (agent): the app can submit a golf attempt AS golf now

Follow-on from the body-limit fix below. With uploads unblocked, the app still sent every attempt
up as `basketball-free-throw` and analyzed it with basketball's phases, because
`app/app/index.tsx` hardcoded the skill id and `analyzeOnDevice` was handed `undefined` for the
skill definition. Both are gone.

**What `undefined` actually did, measured on a real stored golf clip.** It is worse than "wrong
coaching" — it **throws**:

```
golf-iron-swing — iron-swing-20260827-f32ed9
  AFTER  (served definition): phases {"address":25,"top":70,"impact":102,"finish":143}
  BEFORE (undefined)       : THREW TypeError: Cannot read properties of undefined (reading 'range')
```

`undefined` falls back to pipeline's `PROTECTED_TEST_DEFAULT_*` arrays, so the attempt gets
measured as `elbowAngle`/`kneeBend`/etc., then `alignAndDiff` indexes golf's reference band by
those names, finds nothing, and reads `.range` off `undefined`. In the app that surfaces as
`uploadAndProcess`'s catch-all "Couldn't upload your attempt." So had we only fixed the body
limit, a golf swing would have uploaded and then died with a generic connection error. Basketball
is **byte-identical** before and after — its defaults and its skill file still agree.

**What changed:**

- `api/src/routes/skills.ts`: `/v1/skills/:id/content` gained a nested **`definition`** —
  `{ frameSignals, phases, metrics, validity }`, exactly `analyzeAttempt`'s fourth parameter.
  Nested rather than flat because `metrics` was already taken by *display* metadata
  (`{name,label,unit}`); the two shapes are different and one key meaning both is the
  hand-synced-duplicate trap that made a new skill render nothing. Also note `definition.phases`
  is RESOLUTION order while `phaseOrder` is DISPLAY order — serving one where the other belongs
  changes how phases are detected, silently.
  **`validity` matters by its absence:** a skill that declares no `armRaiseSignal` skips the
  arm-raise gate entirely, which is what golf needs (no release phase). Basketball declares
  `wristY` and keeps its gate.
- `app/lib/onDeviceExtraction.ts`: `analyzeOnDevice`'s `skill` parameter is now **required**,
  not `| undefined`, plus a runtime guard for a server that doesn't serve `definition`.
  `analyzeAttempt`'s own parameter stays optional — that optionality is for server-side callers
  and the golden oracle, and it was only ever the app that shouldn't have been using it.
- `app/app/index.tsx`: `SKILL_ID` const → `skill` state, `SkillPicker` on the **preview** stage
  (the camera screen stays zero-chrome per ui-design.md §1), directly above the button that acts
  on it. All five call sites read the state.
- `app/lib/skillPreference.ts` (new): the choice survives a relaunch, via one small JSON file
  through `expo-file-system` — already a dependency — rather than AsyncStorage, which is a new
  NATIVE module and therefore a new EAS build for one string. **`File` implements `Blob`, so
  `text()` is Blob's async one; `textSync()` is the sync read.** Best-effort both ways, warning
  not throwing, same precedent as `localVideoStorage.ts`. A stored id is reconciled against
  `GET /v1/skills` on mount, since that list is `SELECT DISTINCT skill FROM video_clips` and a
  skill leaves it when its last clip does.

**What this means for you:** `GET /v1/skills/:id/content` is now the single source for both what
the app renders AND what it measures with. If you add a field to `SkillDefinition` that
`analyzeAttempt` reads, add it to `AnalysisDefinition` in `api/src/routes/skills.ts` too, or the
app and the server will quietly disagree about the same clip — which is exactly the class of bug
this entry is about.

Verified: `pipeline` 237, `api` 28 (+4), `app` 44 (+13), `coach` 40, `workers` 18,
`skill-registry` 32, `supabase-client` 7, `check-state` ok, `tsc -p app` clean. The before/after
table above is a real Supabase extraction through the real route, not a fixture. **Not verified on
a device** — no agent here can drive one.

---

## 2026-09-01 — Travis (agent): a golf swing hung the app on "Uploading", and it was the API's body limit

Travis filmed a golf iron swing on a real device and the record screen sat on
"Uploading… 0%" forever. A basketball clip through the same build worked. The
`api` log had the answer: `FST_ERR_CTP_BODY_TOO_LARGE`.

**Root cause.** `POST /v1/attempts/:id/submit-extraction` carries EVERY frame's
landmarks in one JSON body (ADR 0015 - the app extracts on-device, the server
re-derives rather than trusting the client), and `buildServer` left Fastify's
**1 MiB default** body limit in place. Measured against a real 240-frame
extraction in `scripts/output/`: **5,020 bytes per frame**. That caps an
attempt at ~209 frames - **about 7 seconds at 30fps**. A basketball free throw
fits under that. A golf swing does not. Nothing about golf was involved: the
same thing happens to a long basketball clip, and it always would have.

**Why it looked like a hang instead of an error.** Two separate things:

1. `api` answers 413 while the phone is still streaming the body, and
   `app/lib/api.ts`'s `fetch` had **no timeout**, so the response never
   surfaced and the promise never settled. Every request now runs under an
   `AbortController` with a 120s ceiling and rethrows as
   `POST /path timed out after 120000ms`, so a stall reaches the error banner.
2. The screen said "Uploading… 0%" from the moment the button was pressed -
   but the first thing that happens is minutes of on-device MediaPipe
   inference, with nothing on the network at all. There is now an `analyzing`
   stage ahead of `uploading` ("Analyzing your form…", spinner, no percentage -
   the native extractor reports no per-frame progress, and a frozen 0% reads
   as broken).

**What changed:**

- `api/src/routes/attempts.ts`: `submit-extraction` opts into a 16 MiB
  `bodyLimit`. Per-route, not server-wide - with no auth in front of this API,
  the other routes have no business accepting a 16 MiB body, and a real-socket
  check confirms `/v1/attempts` still 413s at 2 MiB. 16 MiB is sized from the
  app's own cap: 20s at 60fps is ~1,200 frames ~= 6 MB.
- `app/lib/clipDuration.ts` (new): `MAX_ATTEMPT_DURATION_SECONDS` now lives in
  one place, and `tooLongMessage` rejects an over-long library pick on-device.
  **iOS ignores expo-image-picker's `videoMaxDuration` for a library pick** -
  it only bounds recording inside the picker - so the option that looked like
  it capped this never did. Travis's clip came from Photos.
- `app/lib/api.ts`: the request timeout above.
- `app/app/index.tsx`: the `analyzing` stage, and the duration guard wired in.

**What this means for you:** if you raise `MAX_ATTEMPT_DURATION_SECONDS`, raise
`SUBMIT_EXTRACTION_BODY_LIMIT_BYTES` with it - clip length *is* payload size
here, ~5 KB per frame, and the two numbers are commented as a pair in both
files. Nothing else moves.

**Still open, and it is the bigger one for golf:** `app/app/index.tsx:29` still
hardcodes `SKILL_ID = 'basketball-free-throw'`, and every call in
`uploadAndProcess` uses it. The `SkillPicker` only exists on the session screen,
where it filters history. **The app cannot submit a golf attempt as golf at
all** - Travis's swing went up labelled basketball and was analyzed with
basketball phases. Fixing that needs two things: the picker moved onto (or
shared with) the record screen, and `/v1/skills/:id/content` widened to serve
`frameSignals`/`phases`/`metrics` so `analyzeOnDevice` can stop passing
`undefined` and fall back to pipeline's basketball-shaped defaults (the
follow-up already noted at `index.tsx:245`). Not started.

Verified: `pipeline` 237, `api` 24 (+1: a 600-frame body through the real
route), `app` 31 (+9: `clipDuration`, request timeouts), `check-state` ok,
`tsc -p app` clean. `tsc -p api` still shows only the pre-existing
`attempts.test.ts:13` stale-mock error from `54e5216`. The body limit was also
proven over a real socket, not just `fastify.inject()`: 20s@30fps (2.67 MiB)
and 20s@60fps (5.33 MiB) both 200. **Not verified on a device** - the app half
of this is unit-verified only, same standing blocker as everything else in
`app/`.

---

## 2026-08-30 (later still) — Travis (agent): the review UI itself was still basketball-shaped

The server was returning golf's phases correctly but `devtools/review/public/app.js` had its own
`const PHASES = ['setup','dip','release','followThrough']` — a NINTH hardcoded site — used in five
places (stills row, phase-still capture, still captions, the compare-tab scrub anchors, and the
"representative frame" pick). Golf attempts rendered with basketball captions. All five now derive
from the resolved `phases` object.

**Order matters in the UI, and `Object.keys` is not enough.** `key_frames` makes a JSON round trip
through Postgres and comes back scrambled — a real golf row reads `top, finish, impact, address`.
Everything user-facing therefore sorts by FRAME INDEX, which is motion order:
`phasesInMotionOrder()` in `app.js` and a `.sort()` in `stages.ts`'s phase summary. Before that
sort, basketball's own summary was displaying `release=85 dip=29 setup=20 followThrough=92`.

**Two pre-existing bugs surfaced while verifying in the browser, both fixed:**

1. **The feature chart had been plotting nothing at all, for either skill, since #11.** It read
   `f.elbowAngle` off the frame object, but frame signals moved into a per-skill `values` bag in
   the skill-registry refactor — and one of its three hardcoded keys (`wristYImage`) is not a
   signal basketball declares either. So it drew an empty box with three wrong labels. It now
   reads the signal names out of `features[i].values` and plots whatever the skill declares.
   Each series is normalised to its own min/max: units are per-skill now and unknowable here
   (golf mixes degrees ~17 with normalised image coords ~0.42), so one shared axis flattens
   everything against the largest.
2. `kvTable` rendered integer frame indices as `24.0000`. Integers now print as integers;
   non-integers keep 4dp.

**What this means for you:** the review tool is the only end-to-end harness we have while the
`app/` binary is blocked, so it being wrong meant golf looked broken even after the server was
right. If you add a skill, nothing in the UI needs touching.

Verified in a real browser on both skills, not just by test. Golf: `address=24 top=70 impact=102
finish=143`, stills captioned Address/Top/Impact/Finish against the correct frames, chart plotting
golf's six real signals with `handHeight` peaking exactly at `top`. Basketball: `setup=76 dip=83
release=141 followThrough=148`, `Release-is-raise check passed`, `Claude: 3 drill(s)`, 4/4 stills.
Suites unchanged (`pipeline` 237, `coach` 30, `skill-registry` 32, `api` 23, `workers` 18,
`scripts` 40, `app` 19); `tsc -p devtools/review` and `node --check app.js` clean. `devtools/review`
still has no test suite — these are browser-verified, not test-verified.

**Testing on a phone:** the review tool already works there — Node binds all interfaces, so
`http://<laptop-LAN-IP>:4500` loads from any device on the same Wi-Fi (verified against
192.168.0.181). The `app/` itself still cannot be built locally: Xcode 16.2 / Swift 6.0.3 /
macOS 15.0.1 here, and Expo SDK 57 wants Swift tools 6.2. EAS Build is the way around that — it
compiles on Expo's own runners, so the local toolchain stops mattering — and `app/eas.json`
already has the `development` profile. It needs an Apple Developer login + 2FA, which is a
`needs-human` step.

---

## 2026-08-30 (later) — Travis (agent): a golf attempt runs END TO END, with real Claude coaching

Ran a real golf swing through the whole pipeline for the first time, via `devtools/review`'s
live-run. `npm start --workspace devtools-review` → POST `/api/live-run?skill=golf-iron-swing`
with `scripts/reference-archive/golf-iron-swing/rory-0s-7s.mp4`:

```
extraction 210/210 · phases address=24 top=70 impact=102 finish=143
metrics 6 · diff 3/5 in band · feedback Claude: 0 drill(s) · rendering 4/4 key-frame stills
[done] ok=true
```

Basketball re-run for regression on `flow-2026-08-02-right.mp4`: `releaseIsRaise passed`,
`Claude: 3 drill(s)`, `4/4 stills`, done. Unchanged.

**Getting there needed three more fixes beyond the phase arrays.**

**1. `devtools/review/stages.ts` was an EIGHTH hardcoded-basketball site** — the earlier sweep
grepped for the literal array and missed this one, which names phases individually. Two bugs:
the phase-detection stage printed `setup=… dip=… release=… followThrough=…`, so golf showed
`setup=undefined dip=undefined …` while still reporting status `ok`; and the release-is-raise
gate ran unconditionally, reading `params.signal` off a `'release'` PhaseDecl and throwing
`runStages: skill has no "release" phase declaring a string params.signal` for any skill without
one. That killed every golf run after extraction had already succeeded. Both fixed: the summary
is built from the resolved phases, and the gate now mirrors `analyzeAttempt`'s own opt-in rule
(`skill.validity?.armRaiseSignal`, skip entirely when absent). Note the old code disagreed with
the real pipeline on WHERE the signal name comes from — they matched for basketball only by
coincidence, since both are `"wristY"`.

**2. `coach` could never call Claude for golf.** Golf ships `drillCatalog: []`, which built
`enum: []` in the tool schema, and the API rejects that outright:
`400 tools.0.custom: Invalid schema: Enum must be a non-empty array`. Every golf attempt fell
back to deterministic coaching, forever, behind one `console.error`. I probed the real API with
three candidate schemas: `enum: []` → 400; `maxItems: 0` → 400 (`'maxItems' is not supported`
under `strict`); **omitting the property and dropping it from `required` → works.** That is the
fix. `parseResult` also had to stop requiring the key (absent is now correct, but any other
non-array value is still rejected), and the system prompt drops its "pick 2 or 3 drills" line
when the catalog is empty. Basketball is untouched — it still gets the enum and still returned
3 drills above.

**What this means for you:** any new skill authored without drills now gets real Claude coaching
instead of silently degrading. If you add a skill, an empty `drillCatalog` is legitimate.

**3. `scripts/harvest-inbox/` clips are UNREVIEWED, and at least one is unusable.** My first
attempt used `pga-11s-24s.mp4` and phase detection collapsed `address` and `top` both onto frame
1 — `handHeightAtTop` then measured exactly 0 against a reference of 1.70. **This is not a
detector bug**: the curated `rory-0s-7s` resolves all four phases correctly on the same code.
Review a harvest clip before treating its output as signal.

`coach` is now 30 tests (24 before, +6). Everything else unchanged: `pipeline` 237,
`skill-registry` 32, `reference-bands` 14, `api` 23, `workers` 18, `scripts` 40, `app` 19,
`supabase-client` 7. `typecheck --workspace pipeline`, `check-state`, and `tsc --noEmit` for
`workers`/`scripts`/`app`/`devtools/review` all clean; `api` still has only the pre-existing
`VideoClipRow.source` error at `api/test/attempts.test.ts:13`.

**Still NOT proven, and the gap is narrower than it looks.** The live-run path uses the
**deprecated Python extractor**, not the on-device iOS one, and it does not touch `api/` or the
`workers` queue at all — it calls the pipeline in-process. So `app/lib/onDeviceExtraction.ts`'s
`extractPhaseStills` and the `api`→`evaluate_jobs`→`coachWorker` path remain unit-verified only.
Both are still blocked on the `app/` binary (STATE.md § Blocked).

Also worth knowing: the review server does not watch files. The one that was running on :4500
had been up since Aug 26 and was serving pre-fix code — restart it after any change or you will
verify the wrong build.

---

## 2026-08-30 — Travis (agent): the hardcoded basketball phase arrays are gone from every server path

Golf's live attempt path used to render zero key-frame stills, silently, and still mark the
attempt `processing_status='complete'`. The cause was a phase list written as a TypeScript
literal in several files — `const PHASES: Phase[] = ['setup', 'dip', 'release', 'followThrough']`
— while `Phases` itself is `Record<string, number>`, per-skill data. Every `phases[phase]` lookup
for golf was therefore `undefined`.

**Every one of those literals is deleted. The phase list is now derived from the resolved
`phases` object at each site — `Object.keys(extraction.key_frames)`, or the equivalent parameter.**
That is deliberately not the skill's declared `phaseOrder`: it is the set detection actually
resolved, so a phase a skill declares but detection failed to resolve never has a still requested
for it. No skill id is branched on anywhere, and no new plumbing or HTTP shape change was needed —
every call site already had the object in hand.

**What this means for you: the handoff doc listed five files. There were seven.** Two more
production sites had the identical literal and are on the same live attempt path:

- `api/src/routes/attempts.ts` — `mintStillUploadUrls` minted basketball's four signed UPLOAD
  urls regardless of skill. The app iterates the keys of that response to decide what to PUT, so
  golf's four stills would have gone to four basketball paths nothing reads back.
- `api/src/media.ts` — `stillUrlsFor` signed basketball's four rendered-still paths on every
  attempt/reference detail response, so a golf attempt's real stills were never signed at all.

Both take the resolved phases now (`result.phases` from the analysis just run;
`extraction.key_frames` for the read paths). If you go looking for the "five files", it is seven,
and they are all done. The remaining `PROTECTED_TEST_DEFAULT_PHASES` in `pipeline/src/keyEvents.ts`
is a deliberate, documented fallback and was not touched.

**Two places now throw where they used to produce nothing.** `renderKeyFrameStills` throws when
the extraction resolved no phases at all, and `extractPhaseStills` (app) throws for the same case.
Previously both produced an empty result with no error — `extractPhaseStills` in particular
computed `(undefined / fps) * 1000` and handed four `NaN` timestamps straight across the bridge
into the native extractor. The app's submit handler already catches and shows its upload error, so
this surfaces rather than crashing a screen.

Second, smaller item, also done: `validateSkill` (`skill-registry/src/load.ts`) now checks
`drillCatalog` entry shape — each entry an object with string `name`/`why`/`how` and a
`fixes: string[]`. That was the one remaining place `toCoachSkillConfig`'s
`unknown[] -> CoachDrillSpec[]` cast could be false at runtime; a drill missing `fixes` threw in
`coach/src/fallback.ts:55` at `d.fixes.some(...)`, after the Claude call was already paid for.
Both real skill files already satisfy it (basketball's six drills carry all four fields, golf's
catalog is empty), so this was latent, not live.

Verified: `pipeline` 237, `coach` 24, `skill-registry` 32, `reference-bands` 14, `api` 23,
`workers` 18, `scripts` 40, `app` 19, `supabase-client` 7 — all passing.
`npm run typecheck --workspace pipeline` and `npm run check-state --workspace scripts` clean.
`npx tsc --noEmit` clean for `workers`, `scripts`, `app`, `devtools/review`; `api` still fails on
the one pre-existing `VideoClipRow.source` error in `api/test/attempts.test.ts:13` (commit
`54e5216`, Aug 9) and nothing else.

Every new test was watched failing first. The golf cases failed with exactly the reported
signature: four `frame undefined not detected, skipping still` warnings and zero uploads in
`renderKeyFrameStills`, and four literal `NaN` timestamps out of `extractPhaseStills`. The
index-pairing test in `scripts/test/renderKeyFrameStills.test.ts` was additionally mutation-checked
— changing `phaseNames[i]` to `phaseNames[0]` in the failure report kills it.

**Still not proven: a real golf attempt end to end through the live app.** That is unchanged and
still blocked on the `app/` binary (STATE.md § Blocked). `devtools/review` has no test suite at
all — only `tsc --noEmit -p devtools/review`, which is clean — so its three call sites are
typecheck-verified, not test-verified. **Out of scope, deliberately:** `PHASE_LABEL` in
`app/components/AttemptComparisonCard.tsx`. `PhaseDecl` has no `label` field, so there is nothing
in the data model to replace it with; it degrades to the raw phase id, so golf renders
"address / top / impact / finish". Unpolished, not wrong.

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
