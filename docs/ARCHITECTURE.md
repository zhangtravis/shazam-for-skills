# Architecture

Record a video of someone attempting a physical skill (basketball free
throw is the only skill implemented today); a pose model tracks their
joints, and the pipeline compares the measured form against a
gold-standard reference, frame by frame, producing a structured diff a
coaching layer can turn into feedback.

**Current scope: pipeline, coaching, data layer, API/workers, and a first
Expo app - minus auth.** `coach/` makes a real Claude call (falls back to a
deterministic stand-in automatically); `api/` + `workers/` are a real,
production-shaped HTTP surface and queue-consumer pair, not a throwaway
bridge - but they run locally on a laptop today, with no auth. Extraction
now runs on the Python extractor for every job, reference and attempt alike
(#38). See "API, workers, and the app" below and
`docs/decisions/0010-api-workers-interim-scope.md` for exactly what's real
vs. interim and why.

## Repo layout

```
pipeline/          Platform-agnostic pose-analysis math and orchestration.
                    Zero Node-only imports, zero filesystem access - runs in
                    a laptop script, api/, and workers/. Not shipped to the
                    phone (ADR 0001).
coach/              Feedback generation: DiffResult -> Claude call (strict
                    tool-use JSON) with an automatic deterministic fallback.
supabase-client/    Generalized Supabase data-access layer (SupabaseStore +
                    QueueStore + storage path builders). Knows the schema,
                    knows nothing about pipeline math.
scripts/            Node-only laptop tooling: CLI entrypoints, and
                    pythonExtraction.ts - the one extraction entrypoint every
                    caller goes through.
extractor/          The only Python in the repo (ADR 0002): MediaPipe native
                    pose extraction, video in -> FrameLandmarks JSON out.
                    Serves both extraction jobs (#38), and is now the ONLY
                    extractor - references, attempts, CLI and devtools alike.
api/                HTTP surface for the app - creates attempts, mints
                    signed upload URLs, enqueues jobs, serves reads with
                    signed media URLs attached. Never touches pipeline math
                    directly; composes SupabaseStore/QueueStore.
workers/            Two long-running queue consumers: mocapWorker.ts
                    (extract_jobs -> extraction + base stills) and
                    coachWorker.ts (evaluate_jobs -> coaching + flaw-callout
                    stills). See "API, workers, and the app" below.
app/                Expo React Native frontend. Talks only to api/ - no
                    Supabase client, no anon key (auth doesn't exist yet).
devtools/           Standing local tools for human QA (e.g. devtools/review,
                    a stage-by-stage pipeline debugger - re-derives every
                    pipeline stage for a stored clip, or runs a fresh upload
                    through the real pipeline live over SSE).
supabase/           SQL migrations - the Supabase CLI's own expected layout,
                    and (as of this session) actually applied through it -
                    see `supabase migration list --db-url ...`.
content/            skills.json - instructions + drill catalog + laterality
                    config, read by scripts/, workers/, and api/.
docs/               This file + PIPELINE.md (pose-analysis implementation
                    guide) + design/ (system diagrams) + decisions/ (ADRs).
```

Each of `pipeline`, `coach`, `supabase-client`, `scripts`, `api`, `workers`,
`app`, and everything under `devtools/` is an npm workspace (see root
`package.json`). `content/` and `supabase/` are plain directories, not
workspaces.

## Where to start reading

1. `pipeline/src/index.ts` - its own comment names the two entrypoints to
   read first.
2. `pipeline/src/analyzeReferenceClip.ts` and `pipeline/src/analyzeAttempt.ts`
   - short, stage-labeled orchestration functions. Each stage is a call
   into one util module (`angles.ts`, `keyEvents.ts`, `diff.ts`, ...); drop
   into that file only once you need to change how one stage works.
3. `docs/PIPELINE.md` - the implementation guide for the pose-analysis math
   itself (phase detection, tolerance bands, DTW, robustness gates). Read
   this before touching any stage's logic - it documents failure modes
   that look reasonable but are wrong, and why the current approach avoids
   them.
4. `supabase-client/src/SupabaseStore.ts` - every real database/storage
   operation this repo performs, one method each.

## Two pipeline entrypoints

Both take a skill's declared `LateralityConfig` (`pipeline/src/laterality.ts`
- see `content/skills.json`'s `laterality` field) alongside the raw
landmarks, since which side is the working limb is no longer a hardcoded
function - see "Canonicalization and laterality" below.

- **`analyzeReferenceClip(frames, lateralityConfig)`** (`pipeline/src/analyzeReferenceClip.ts`)
  - offline, one curated reference clip at a time: derive canonical-frame
  side/fps/phases/features (`deriveRenderableClip`) → collapse to the six
  contract metrics (`computePhaseMetrics`). Every reference clip for a skill
  is analyzed this way; there is no "representative clip" concept - every
  clip gets its own extraction and contributes to the skill's aggregate band
  (see "Data model" below).

- **`analyzeAttempt(frames, referenceProfile, lateralityConfig)`** (`pipeline/src/analyzeAttempt.ts`)
  - the live-attempt path: canonicalize (`canonicalizeFrames`) → resolve
  laterality (`resolveLaterality`) → validity gate (`checkAttemptValidity`,
  rejects degenerate input BEFORE phase detection runs) → laterality-
  confidence gate (`checkLateralityConfidence`, rejects a too-close-to-call
  side pick - deliberately AFTER the gross validity checks so an empty/no-
  person clip still reports that more specific reason, see the stage
  doc comment in `analyzeAttempt.ts`) → features/phases → release-raise
  check (`checkReleaseIsRaise`) → metrics → diff against `referenceProfile`
  (`alignAndDiff`). Returns a discriminated union (`{valid: false,
  validity}` vs. the full result) so an invalid attempt can never be
  mistaken for a real diff.

Both entrypoints are pure functions over already-extracted landmarks -
neither touches Supabase, the filesystem, or a browser. `scripts/` is what
drives extraction and persistence around them.

## Canonicalization and laterality

Two stages run on every clip - reference or attempt - before any feature is
computed, replacing what used to be a single hardcoded `pickShootingSide`
visibility check. Full detail (including a real occlusion-noise bug this
uncovered and fixed) in `docs/PIPELINE.md` §4; short version:

- **Canonicalization** (`canonicalizeFrames`) rotates a clip's world
  landmarks into a single body-relative frame, so metrics that depend on an
  absolute lateral/forward axis are comparable across clips filmed from
  different azimuths. Measurably a no-op for the current six metrics (all
  are single-joint angles, a fixed-axis angle, or a distance ratio - each
  already rotation-invariant) - the value is in what it enables later
  (a decomposed flare metric, a consistent renderer frame), not a change to
  today's numbers.
- **Laterality** (`resolveLaterality`) picks the working limb from a
  declared per-skill config (`model`/`limbSet`/`signal`/`landmark`) instead
  of wrist visibility, so it generalizes past "shooting arm" and works from
  any camera azimuth without needing to know it. Only `model: 'dominant_limb'`
  is implemented; `bilateral_symmetric`/`stance_handedness` are declared
  types with no consumer yet and throw if requested.

**Camera angle does not gate which reference data an attempt is compared
against.** Earlier iterations of this pipeline grouped reference clips by
camera angle and matched an attempt to whichever group's orientation was
closest. That grouping has been retired: there is exactly one tolerance
profile per skill (see `reference_bands` below), built from every reference
clip regardless of camera angle. `computeCameraOrientation` /
`orientationToYawDegrees` are still computed (as part of canonicalization)
and persisted per extraction, but purely as descriptive metadata (useful for
QA - see "Known limitation" below), not as a routing decision.

## One extraction runtime, one shared math layer

[ADR 0001](decisions/0001-server-side-pose-extraction.md) decided extraction
runs off-device for **both** jobs - reference clips and user attempts - and
its first stated consequence is "one extraction runtime instead of two." The
hackathon build's duplication (a browser harness for reference clips, a
WebView for attempts) is the exact problem that ADR names. [ADR
0002](decisions/0002-python-only-for-the-extractor.md) names the replacement:
one Python service in `extractor/`, MediaPipe's native binding, no browser
and no WASM.

| Job | Runs where | Notes |
|---|---|---|
| Reference clip extraction | `scripts/pythonExtraction.ts` -> `extractor/` | Offline, batch, no latency pressure. Driven by `scripts/ingestReferences.ts`. |
| User attempt extraction | **the same module, the same code path**, as of [ADR 0012](decisions/0012-attempt-extraction-uses-python.md) and #38 | Asynchronous, not real-time; the target is p50 < 30s ([#24](https://github.com/zhangtravis/shazam-for-skills/issues/24)). Measured 5-9x faster than the browser harness it replaced; a full attempt (extract → analyze → coach → complete) now runs ~23-25s end to end, Claude call included. The app uploads a clip and never runs a pose model ([#17](https://github.com/zhangtravis/shazam-for-skills/issues/17)): no MediaPipe, no WebView, no `pipeline` in the bundle. |
| Angle / key-event / DTW / diff math | `pipeline/` (shared, platform-agnostic) | Identical math regardless of which job produced the landmarks - see `docs/PIPELINE.md` for the full implementation guide, including the failure modes that shaped this design. |

**Sharing one runtime is a correctness requirement, not just deduplication.**
A tolerance band is a measurement comparison: `diffMetric` asks whether a
user's value falls inside a range built from reference clips. That is only
meaningful if both numbers came from the same instrument. Extract references
with one implementation and attempts with another, and any systematic
difference between them lands in the user's diff *as if it were a form
error* - a constant offset on every user, invisible in testing because both
paths "work", and indistinguishable from real coaching signal. **This was
true in production, not just a theoretical risk**: before ADR 0012,
`ingestReferences.ts` extracted references with the Python extractor while
`mocapWorker.ts` extracted attempts with the browser harness - measured
divergence between the two on real clips exceeded a full tolerance-band
width on several metrics, and flipped `side` outright on one clip. Closed
for the two paths that matter most (production attempts, and
`scripts/analyzeAttempt.ts`, the dev-loop CLI that rehearses them locally).

**The swap has landed.** Every caller - `workers/mocapWorker.ts`,
`scripts/analyzeAttempt.ts`, `scripts/ingestReferences.ts`,
`scripts/extractReferencePoses.ts`, and `devtools/review`'s live run - now
goes through `scripts/pythonExtraction.ts`. ffprobe (`probeVideo.ts`)
remains the frame-rate authority and is passed to the extractor as `--fps`,
so the pose engine was the only variable that changed.

`scripts/browserExtraction.ts`, `scripts/extract.html` and
`scripts/staticServer.ts` are now **orphaned but deliberately kept**: they
are the only oracle #12 can grade the native extractor against, and that
grading is not finished (see below). Delete them when #12 closes, not
before - #38's last acceptance box.

**The two engines do NOT agree yet, and that is the point of #38.** Measured
2026-08-06 on three real clips, metric delta expressed as a fraction of that
metric's `content/skills.json` tolerance:

| Clip | Detection | Phases | Worst metric drift |
|---|---|---|---|
| `flow-2026-08-02-right.mp4` (720p CFR) | 240/240 both | within 2 frames | 50% of one tolerance |
| `flow-2026-08-02-left.mp4` (720p CFR) | 240/240 both | `setup` off by 10 frames | **262% of one tolerance** |
| `IMG_0073.MOV` (4K iPhone) | 159/159 both | within 1 frame | 44% of one tolerance |

Both engines detect every frame; they disagree about *which frame* each
phase starts on, and phase detection amplifies a small landmark difference
into a large metric one. That divergence is exactly the constant offset
#38 describes - it was landing in every user's diff as if it were a form
error, because the band was already built natively while attempts were
extracted under WASM. Running both jobs on one engine removes it. It does
**not** yet establish that the native numbers are the CORRECT ones; that is
still #12, and `extractor/README.md`'s ffmpeg-normalization gap is the
leading suspect for the residual.

**Known-fragile, if you do run the kept browser path as #12's oracle:**
headless-Chromium MediaPipe extraction opens a WebGL context internally
even with `delegate: 'CPU'` - watch for `WebGL: CONTEXT_LOST_WEBGL`. The
failure mode to fear is silence rather than a crash; the previous build hit
a `PoseLandmarker` timestamp bug where every clip after the first returned
zero detections with no error at all. Do not invest in Chromium GPU-flag
tuning.

## Data model

Four Supabase tables, each owning exactly one concept (full DDL in
`supabase/migrations/0001_schema.sql`). RLS is enabled on all four
(`0003_rls_policies.sql`): read-only for `authenticated`, no write policies
anywhere - every write, from any caller, goes through the service-role key.
`SupabaseStore('service')` (what `scripts/` uses) carries BYPASSRLS and is
unaffected; `SupabaseStore('anon')` sees only reference rows plus rows owned
by the signed-in user (`video_clips.user_id` isn't populated by anything yet
- no auth system exists - so an anon-key attempt row is unreadable by
anyone until issue #4 lands). See `docs/superpowers/specs/2026-07-29-rls-policies-design.md`
and `STATE.md` for what's actually been verified live.

```
video_clips          - what the clip IS (metadata, storage location, role)
pose_extractions      - what was EXTRACTED from it (same shape, reference or attempt)
reference_bands        - the AGGREGATE derived from every reference extraction for a skill
attempt_evaluations     - the COMPARISON result for one attempt against a band
```

- **`video_clips`** - `id, skill, role ('reference'|'attempt'), label, storage_path, user_id, session_id, processing_status, processing_error, created_at`. `label` is a human-readable identifier and is only ever set for `role='reference'` (enforced by a check constraint); `storage_path` is always the real file location and is never overloaded to double as a label. `user_id`/`session_id` are unused today (no auth/session system exists) - present so a future multi-user feature is a data backfill, not a schema migration. `processing_status` (`pending`/`processing`/`analyzing`/`complete`/`invalid`/`error`, `0005_attempt_processing_status.sql`) is only meaningful for `role='attempt'` rows - it's the single source of truth `api/`'s `GET /v1/attempts/:id` polls, written by `api/` (submit) and both workers (every later transition), so a caller never has to infer status by checking whether `pose_extractions`/`attempt_evaluations` rows exist yet.

- **`pose_extractions`** - `id, clip_id, fps, canonical_yaw_degrees, shooting_side, side_corrected, key_frames, features, landmarks, dtw_confidence, created_at`. **One row per (clip, extraction run), not one row per clip.** Re-running extraction (e.g. after improving the pose model or feature logic) inserts a new row against the same `clip_id` rather than overwriting the old one - extraction history is preserved. Callers wanting "the current extraction" for a clip take the most recent row (`SupabaseStore.getLatestPoseExtraction` / `getLatestPoseExtractionsForSkill`). `features` (the six `ContractMetrics`) is the same shape whether the extraction came from a reference clip or a live attempt - this is what makes the two trivially diffable. `landmarks` is the raw per-frame `FrameLandmarks[]`, including undetected frames.

- **`reference_bands`** - `id, skill (unique), metrics, source_extraction_ids, updated_at`. **One row per skill, not one per camera angle.** `metrics` is a `ToleranceProfile` (`pipeline/src/types.ts`) built by `buildToleranceProfile` (`pipeline/src/diff.ts`) over every reference clip's current `features`, regardless of which camera angle each clip was filmed from. `source_extraction_ids` records exactly which `pose_extractions` rows contributed, for traceability. Adding a 5th/6th/7th reference clip from any angle just means re-running `scripts/extractReferencePoses.ts`, which re-aggregates and upserts this same row.

- **`attempt_evaluations`** - `id, pose_extraction_id, reference_band_id, previous_evaluation_id, diffs, coach_output, feedback_text, created_at`. `previous_evaluation_id` links to the same skill's prior evaluation (if any), an explicit queryable chain for progress-note memory recall rather than something reconstructed from context. `coach_output` holds the full structured feedback shape (`pipeline/src/coachOutput.ts`'s `CoachOutput`) even when it came from the deterministic fallback rather than a real LLM call.

**Known limitation - camera-angle pooling, and laterality's honest limit:**
`resolveLaterality` (`pipeline/src/laterality.ts`) determines the working
limb from a kinematic signal (`excursion` - range of motion across the
clip, not final position - as of GitHub issue #9; see `docs/PIPELINE.md`
§4.2), confidence-gated against occlusion noise. This closed two real bugs:
an occluded landmark's noisy position estimate outscoring the true, visible
limb, and (separately) a two-handed motion's guide arm legitimately
out-scoring the shooting arm on a final-position signal. It does not
resolve - and cannot, since it's physical rather than a bug - the case
where the motion itself is genuinely close to symmetric (a back-view clip
whose release doesn't favor one arm kinematically either): that clip's
`confident` comes back `false`, and BOTH `analyzeAttempt` (hard-fails with
`ambiguous_laterality`, see `validity.ts`) and `reference-bands`'
`rebuildReferenceBand` (excludes the clip's metrics from the pooled
`reference_bands` row, while its `pose_extractions` row is still written)
handle that explicitly rather than silently trusting a coin-flip-adjacent
pick. `rebuildReferenceBand` re-derives each candidate extraction's
confidence from its own stored `landmarks` rather than trusting a value
computed at ingest time - nothing persists `lateralityConfident`/
`marginRatio` as its own column, so this is the one place, shared by every
caller (`scripts/ingestReferences.ts` today, a future HTTP route per #12/#13
later), where that check actually happens; an ingest script skipping it
itself would not be a second layer of safety, it would be the only one.
What remains open: the `CONFIDENCE_MARGIN_RATIO` threshold (`laterality.ts`)
is a starting point calibrated against a small number of real clips, not a
value derived from theory or validated against a large clip set - revisit
if a wider set of reference clips shows it wrong in either direction.
`reference_bands` still pools every CONFIDENT reference clip for a skill
into one band regardless of camera angle (that part of the design is
unchanged and is a separate concern from laterality confidence).
`pose_extractions.side_corrected` exists as a placeholder for a future
manual correction but is always `false` today - no such correction is
implemented.

## API, workers, and the app

The real end-to-end loop, running locally today (see
`docs/decisions/0010-api-workers-interim-scope.md` for what's a deliberate
stand-in vs. the eventual production shape from `docs/design/README.md`):

```
1. App     POST /v1/attempts {skill}
   api/    creates video_clips (role=attempt) -> {attemptId, uploadUrl}
2. App     PUT video bytes directly to Storage via uploadUrl
3. App     POST /v1/attempts/:id/submit
   api/    marks processing_status='processing', enqueues extract_jobs
4. mocapWorker.ts   extract_jobs -> download clip -> ffprobe for fps ->
                    extract (scripts/pythonExtraction.ts -> extractor/,
                    same as scripts/analyzeAttempt.ts - ADR 0012) ->
                    analyzeAttempt() -> invalid: mark 'invalid', done. valid:
                    createPoseExtraction, render BASE stills (all four
                    phases concurrently), mark 'analyzing', enqueue
                    evaluate_jobs
5. coachWorker.ts   evaluate_jobs -> re-derive the diff (alignAndDiff, cheap
                    and pure - not persisted twice) -> re-download the clip
                    concurrently with generateFeedback() (independent of
                    each other - ADR 0012) -> createAttemptEvaluation ->
                    render the flaw-callout pass onto the stills (two-pass
                    rendering, docs/PIPELINE.md §11) -> mark 'complete' ->
                    delete the uploaded video (best-effort, ADR 0014)
6. App     polls GET /v1/attempts/:id every ~2s until status is terminal
```

- **`api/`** (Fastify) never touches pipeline math directly - every route
  composes `SupabaseStore`/`QueueStore` calls. No auth middleware anywhere;
  CORS is wide open. Endpoints: `POST /v1/attempts`, `POST
  /v1/attempts/:id/submit`, `GET /v1/attempts/:id`, `GET
  /v1/attempts?skill=`, `GET /v1/reference-clips?skill=`, `GET
  /v1/reference-band?skill=`, `GET /v1/skills`, `GET
  /v1/skills/:id/content` (instructions + drill catalog - the only place
  `content/skills.json` gets read over HTTP, since `coach_output` only
  carries `drillNames`, not resolved drill text).
- **`workers/`** are plain poll loops (`workers/src/queueLoop.ts`) against
  pgmq via Supabase's hosted Queues feature (`QueueStore`, `supabase-js`
  against the `pgmq_public` schema - no separate Postgres connection
  needed). Requires a one-time manual step before either queue exists: enable
  the `pgmq` extension and expose `pgmq_public` in the Supabase dashboard,
  then apply `supabase/migrations/0006_queues.sql` - see that file's header
  for exact steps. Stateless by design: `coachWorker.ts` re-downloads the
  video rather than assuming `mocapWorker.ts`'s temp file still exists, since
  the two are independently scalable processes in the real architecture, not
  a pipeline sharing local state.
- **`app/`** talks only to `api/` over HTTP - no Supabase client, no anon
  key. This is what makes skipping auth clean rather than a hack: the app
  never needed direct database access in the first place, `api/` (holding
  the service key server-side) was always meant to be the only thing with
  real access once auth exists too. It also renders progressively (ADR
  0013) - `AttemptView`'s `extraction`/`stillUrls` populate at
  `'analyzing'`, `diffs`/`coachOutput` only at `'complete'`, and the app
  shows each half as soon as its own data exists rather than waiting for
  both.
- **Extraction** (`scripts/pythonExtraction.ts`, wrapping
  `extractor/extract_poses.py`) is shared by every caller:
  `scripts/analyzeAttempt.ts`, `scripts/ingestReferences.ts`,
  `scripts/extractReferencePoses.ts`, `workers/src/mocapWorker.ts`, and
  `devtools/review`'s live run. One entrypoint, no branching on job type -
  the shape #38 requires. `mocapWorker.ts` no longer runs a static file
  server or a Chromium session at all; the extractor reads the temp file
  straight off disk. **`scripts/browserExtraction.ts` still exists** but
  has no caller: it is kept only as the oracle #12 grades against.

## Storage buckets

Two buckets, both private (signed URL or the service-role key required to
read; see `supabase/migrations/0004_storage_access_scoping.sql`, which
supersedes every policy in `0002_storage_policies.sql`):

| Bucket | Path convention |
|---|---|
| `video-clips` | `<skill>/<role>/<filename>` - e.g. `basketball-free-throw/reference/free-throw-back.mp4`. Neither bucket is client-writable: every upload uses the service-role key or a signed upload URL minted with it. Reads are scoped to the owning user, with reference clips readable by any signed-in user. **Reference clips are permanent. An `attempt` clip's video is deleted once `coachWorker.ts` marks it `'complete'`** (ADR 0014) - nothing server-side needs it again after that (landmarks/stills/coaching text all persist separately), and the user's own recording is the durable copy going forward (`app/lib/localVideoStorage.ts` moves it into the device's Documents directory before upload, independent of what happens to the cloud copy). An `'invalid'`/`'error'` attempt's video is NOT deleted (scoped out of ADR 0014 deliberately, not an oversight). |
| `rendered-frames` | `<skill>/<pose_extraction_id>/<phase>.png` - cached skeleton-overlay stills, regenerable from a `pose_extractions` row at any time via `scripts/renderExtractionStills.ts`. Unaffected by the attempt-video deletion above - these persist regardless. |

All path construction goes through `supabase-client/src/paths.ts` - never
an inline template string - so a writer and a reader can never drift apart
on the convention.

No numeric data (phases, metrics, tolerance bands) is cached in storage -
it's natively queryable straight from `pose_extractions`/`reference_bands`
in Postgres, so a JSON cache would just be a second copy that can drift
from the source of truth.

`SupabaseStore` (`supabase-client/src/SupabaseStore.ts`) is the only code
that talks to Supabase directly - one method per real operation this repo
performs, constructed with `role: 'service'` in `scripts/` today and
(eventually) `role: 'anon'` from a client, against the same tables/buckets
under RLS.

## CLI tools (`scripts/`)

Run from the `scripts/` directory; each needs `SUPABASE_URL` and
`SUPABASE_SECRET_KEY` set (copy `.env.example` to `.env`).

| Command | Does |
|---|---|
| `npm run server` | Local static file server for the retired `extract.html` harness. No longer needed by any extraction command - kept only so the browser extractor can still be run as #12's oracle. |
| `npm run seed-references [skillId] [label ...]` | Uploads local files from `downloads/` to the `video-clips` bucket and creates their `video_clips` row (`role='reference'`) if one doesn't exist yet. With no labels, registers every `.mp4` in `downloads/`. |
| `npm run download-references [skillId]` | Pulls every registered reference clip from `video-clips` into `downloads/`. |
| `npm run extract-references [skillId]` | Full reference-clip pipeline run: extract landmarks → `analyzeReferenceClip` → insert a `pose_extractions` row per clip → aggregate every clip's current extraction into one `reference_bands` row. |
| `npm run render-frames [skillId]` | Renders and uploads skeleton-overlay stills for each reference clip's current extraction into `rendered-frames`. |
| `npm run analyze-attempt -- [label] [--dry-run]` | Runs the full live-attempt path (validity → phases → metrics → diff → `coach`'s real Claude call, automatic fallback if no key/on error) against a downloaded clip; persists `video_clips` + `pose_extractions` + `attempt_evaluations` rows and renders stills unless `--dry-run`. Same orchestration `workers/` runs, just synchronous and driven by a local file instead of a queue message. |
| `npm run laterality-report [skillId]` | Scores every candidate `LateralitySignal` against a skill's ground-truth clips (real + mirrored) and recommends which to declare - see "Testing" below and GitHub issue #37. Read-only, no DB/network access. |

## Testing

Every file in `pipeline/src/` has a corresponding test file in
`pipeline/test/`. Run with `npm test --workspace pipeline`. Two kinds of
test exist, both are expected:

- **Synthetic unit tests** - isolate one function's logic with constructed
  inputs (e.g. `laterality.test.ts`'s per-signal and confidence-gating cases).
- **Real-clip regression anchors** - `pipeline/test/fixtures/real-clip-*.json`
  are actual captured landmark series from real reference clips. Tests built
  on them (e.g. `renderable.test.ts`, `analyzeReferenceClip.test.ts`,
  `analyzeAttempt.test.ts`) assert exact, previously-verified values (phase
  indices, detection rates, validity outcomes) - these catch a regression
  in measurement *accuracy*, not just a crash. When changing any stage of
  the pipeline (phase detection, feature extraction, validity thresholds,
  etc.), add a new real-clip-backed assertion rather than relying solely on
  synthetic cases - synthetic tests can't catch a change that's wrong only
  on real, noisy data.
- **Declaration validation** - `lateralityDeclarations.test.ts` is a
  different kind of test from the two above: it doesn't check the pipeline's
  CODE, it checks a skill's `content/skills.json` DATA against real
  ground-truth clips (real-clip fixtures plus their mirror images, via
  `pipeline/src/mirror.ts`) and fails if the declared `laterality.signal`
  is measurably wrong, or if the evidence it cites
  (`validatedAgainstFixtures`/`worstMarginRatio`) doesn't match what's
  actually measured. See GitHub issue #37,
  `docs/decisions/0009-laterality-signal-validation.md`, and
  `docs/PIPELINE.md` §4.2. Ground truth for each skill lives in
  `pipeline/test/fixtures/laterality-ground-truth.json` - a second skill's
  ground truth is a new entry there plus its own real-clip fixtures, no new
  TypeScript in the guard itself (fixtures are picked up via
  `import.meta.glob`, not one-by-one static imports).

This test suite is the primary correctness signal for this repo - there is
no separate integration/QA environment. Keep it passing, and extend it
whenever a change could plausibly shift a measured value, not just when a
function's signature changes.

## Out of scope

- **Auth/multi-user support** - `video_clips.user_id`/`session_id` exist in
  the schema for this but nothing populates or reads them yet. This is the
  main thing standing between today's local loop and the real production
  architecture - see `docs/decisions/0010-api-workers-interim-scope.md`.
- **#12's accuracy verdict.** The swap has landed (every caller is native
  now), but "are the native numbers RIGHT?" is unanswered - the two engines
  measurably disagree, see "One extraction runtime" above. ffmpeg
  normalization (720p, rotation metadata, constant frame rate) is the
  leading suspect and is not built.
- **pgmq/pgmq queues deployed anywhere but this Supabase project's own
  Postgres** and **real horizontal scaling of either worker** - both run as
  a single local process today.
- **Realtime push to the phone** - the app polls `api/` instead; Realtime
  needs an RLS-scoped signed-in user to subscribe as, which doesn't exist
  without auth.
- **On-device pose extraction.** Not a deferred feature - a decided-against
  one. ADR 0001 makes the app a thin client that runs no pose model, and #38
  requires reference clips and attempts to share one extractor so a tolerance
  band is never calibrated to an instrument that does not measure the user.
  ADR 0001's own revisit trigger is measured latency (#24), not preference.
