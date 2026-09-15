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
bridge - but they run locally on a laptop today, with no auth. **Pose
extraction runs on-device** via the official MediaPipe iOS SDK - the same
Swift code for both jobs, on the phone for attempts and in the iOS Simulator
on a Mac for reference clips (ADR 0015). See "API, workers, and the app"
below and `docs/decisions/0010-api-workers-interim-scope.md` for what else
is interim vs. real.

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
scripts/            Node-only laptop tooling: CLI entrypoints, plus
                    iosExtraction.ts/ingestReferencesIOS.ts - the production
                    extraction entrypoints (ADR 0015). pythonExtraction.ts
                    still exists but is deprecated.
extractor/          Python MediaPipe extraction (ADR 0002) - deprecated
                    (ADR 0015), kept for comparison/reference. No longer the
                    production extraction path for either job.
app/modules/        Real Expo Native Module wrapping the official
pose-extractor/     MediaPipeTasksVision iOS SDK - what the app calls
                    on-device to extract an attempt's landmarks.
mac-reference-       Runs that same Swift extraction code (shared by file
harness/            path, not copied) in the iOS Simulator, so reference
                    clips are processed by the identical instrument as
                    attempts. Driven by scripts/ingestReferencesIOS.ts.
api/                HTTP surface for the app - creates attempts, accepts
                    on-device extraction results, enqueues jobs, serves
                    reads with signed media URLs attached. Never touches
                    pipeline math directly; composes SupabaseStore/QueueStore.
workers/            One long-running queue consumer: coachWorker.ts
                    (evaluate_jobs -> coaching feedback only). Renders
                    nothing and touches Storage not at all (ADR 0018) - the
                    phone draws and uploads both overlay passes itself. See
                    "API, workers, and the app" below.
app/                Expo React Native frontend. Extracts + validates a shot
                    on-device before any network call; talks to api/ for
                    everything else - no Supabase client, no anon key (auth
                    doesn't exist yet). Screen structure, theme tokens and how
                    to run it: app/README.md.
devtools/           Standing local tools for human QA (e.g. devtools/review,
                    a stage-by-stage pipeline debugger - re-derives every
                    pipeline stage for a stored clip, or runs a fresh upload
                    through the real pipeline live over SSE).
supabase/           SQL migrations - the Supabase CLI's own expected layout,
                    and (as of this session) actually applied through it -
                    see `supabase migration list --db-url ...`.
content/            skills/*.json - one file per skill (frame signals, phases,
                    metrics, laterality config, instructions, drill catalog),
                    loaded via skill-registry's loadSkill/listSkillIds.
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
- see `content/skills/basketball-free-throw.json`'s `laterality` field)
alongside the raw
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
  any camera azimuth without needing to know it. `dominant_limb` (optionally
  combining several `signals`, as tennis does) and `stance_handedness` (golf)
  are implemented; `bilateral_symmetric` is a declared type with no consumer
  yet and throws if requested.

**Camera angle does not gate which reference data an attempt is compared
against.** Earlier iterations of this pipeline grouped reference clips by
camera angle and matched an attempt to whichever group's orientation was
closest. That grouping has been retired: there is exactly one tolerance
profile per skill (see `reference_bands` below), built from every reference
clip regardless of camera angle. `computeCameraOrientation` /
`orientationToYawDegrees` are still computed (as part of canonicalization)
and persisted per extraction, but purely as descriptive metadata (useful for
QA - see "Known limitation" below), not as a routing decision.

## One extraction instrument, one shared math layer

**Reference clips and user attempts run through the identical extraction
code today - the official MediaPipe iOS SDK, in Swift.** [ADR
0015](decisions/0015-on-device-ios-extraction.md) is the current decision
record; it supersedes [ADR 0001](decisions/0001-server-side-pose-extraction.md)'s
"extraction runs off-device" stance now that on-device proved to have the
property that actually mattered (one shared instrument for both jobs), not
the one ADR 0001 was worried about losing.

| Job | Runs where | Notes |
|---|---|---|
| Reference clip extraction | `mac-reference-harness/` (iOS Simulator on a Mac) via `scripts/ingestReferencesIOS.ts` | Offline, batch, no latency pressure. Shares `PoseExtractionHarness.swift` with the app module by file path, not a copy. |
| User attempt extraction | `app/modules/pose-extractor` (the same Swift code, running on the phone) | Runs before the app makes any network call - an invalid attempt is caught locally with no round trip. `api/`'s `POST .../submit-extraction` re-derives the diff server-side from the raw landmarks; it never trusts a client-computed result. |
| Angle / key-event / DTW / diff math | `pipeline/` (shared, platform-agnostic TypeScript) | Identical math regardless of which job produced the landmarks - see `docs/PIPELINE.md` for the full implementation guide. |

**Why sharing one instrument matters, not just which instrument:** a
tolerance band is a measurement comparison - `diffMetric` asks whether a
user's value falls inside a range built from reference clips, which is only
meaningful if both numbers came from the same instrument. This repo has hit
that bug for real twice before landing on-device: browser vs. Python
extraction disagreed by more than a full tolerance-band width on several
metrics and flipped `side` outright on one clip (ADR 0012); the on-device
parity experiment that led to ADR 0015 found the same shape of bug between
Python and iOS on 2 of 8 real clips, root-caused to a pipeline-level
laterality bug rather than a platform difference (fixed - see issue #42 and
`ondevice-parity-findings.md`).

**History, not current state:** `extractor/` (Python), `scripts/pythonExtraction.ts`,
`scripts/ingestReferences.ts`, and `scripts/browserExtraction.ts` all still
exist. The Python path is deprecated but kept for comparison/reference
(ADR 0015); the browser/WASM path was already orphaned before that and is
kept only as issue #12's oracle. Neither is what a new caller should use -
see ADR 0015 and each file's own deprecation header.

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

- **`video_clips`** - `id, skill, role ('reference'|'attempt'), label, storage_path, user_id, session_id, processing_status, processing_error, created_at`. `label` is a human-readable identifier and is only ever set for `role='reference'` (enforced by a check constraint). `storage_path` is the real file location for a `role='reference'` row; for `role='attempt'` it's a well-formed but never-written placeholder as of ADR 0015 (`storage_path` is `not null`, and the video it would name stays on-device permanently) - known debt, not a bug, see ARCHITECTURE.md's "API, workers, and the app" and STATE.md. `user_id`/`session_id` are unused today (no auth/session system exists) - present so a future multi-user feature is a data backfill, not a schema migration. `processing_status` (`pending`/`processing`/`analyzing`/`complete`/`invalid`/`error`, `0005_attempt_processing_status.sql`) is only meaningful for `role='attempt'` rows - it's the single source of truth `api/`'s `GET /v1/attempts/:id` polls, written by `api/` (submit-extraction) and both workers (every later transition), so a caller never has to infer status by checking whether `pose_extractions`/`attempt_evaluations` rows exist yet.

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
caller (`scripts/ingestReferencesIOS.ts` today), where that check actually
happens; an ingest script skipping it itself would not be a second layer of
safety, it would be the only one. See `laterality.ts`'s own doc comment on
`CONFIDENCE_MARGIN_RATIO` for the current threshold and how it was
calibrated - not restated here so this file doesn't drift from it again.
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

Neither the attempt video nor a raw attempt still ever reaches Supabase - only
landmarks and two passes of already-rendered PNGs do
([ADR 0018](decisions/0018-on-device-overlay-rendering.md)):

```
1. App     extracts + validates on-device (app/modules/pose-extractor +
            pipeline's analyzeAttempt) before any network call. Invalid:
            shown locally, nothing sent.
2. App     POST /v1/attempts {skill}
   api/    creates video_clips (role=attempt) -> {attemptId}
3. App     POST /v1/attempts/:id/submit-extraction {landmarks}
   api/    re-derives the diff server-side (analyzeAttempt again, never
            trusting the client's) -> invalid: mark 'invalid'. valid:
            createPoseExtraction, mark 'analyzing', enqueue evaluate_jobs,
            mint one signed upload URL per phase straight to
            rendered-frames -> {stillUploadUrls}
4. App     draws pass 1 on-device (pipeline's buildOverlayPlan ->
            OverlayRenderer.swift, base skeleton only) from the landmarks
            and stills it already has, then PUTs each finished PNG to the
            stillUploadUrls entry step 3 already minted. The DRAWING needs
            no round trip - it never waits on api/ - but the upload URLs it
            PUTs to were minted back in step 3's submit-extraction response,
            not fetched fresh here. Before drawing, persists this
            attempt's raw stills + key-frame landmarks to
            Paths.document/pending-stills/<attemptId>/ (app/lib/
            pendingStills.ts), since pass 2 needs them and nothing server-
            side can hand them back later (GET /v1/attempts never selects
            `landmarks` - see the data model section below).
5. coachWorker.ts   evaluate_jobs -> re-derive the diff (alignAndDiff, cheap
                    and pure - not persisted twice) -> generateFeedback() ->
                    createAttemptEvaluation -> mark 'complete'. Touches
                    Storage not at all.
6. App     polling GET /v1/attempts/:id (below) sees 'complete' with a
            coachOutput, POSTs /v1/attempts/:id/still-upload-urls for a
            fresh set of (single-use) upload URLs, draws pass 2 on-device -
            the same still re-drawn with a flaw-callout circle around the
            priority joint coaching named - then uploads, and only then
            clears the persisted inputs (app/lib/renderCallout.ts,
            app/components/CalloutRenderer.tsx). A failure here leaves the
            inputs on disk for the next launch to retry, rather than losing
            the callout.
7. App     polls GET /v1/attempts/:id every ~2s until status is terminal
```

- **`api/`** (Fastify) never touches pipeline math directly - every route
  composes `SupabaseStore`/`QueueStore` calls. No auth middleware anywhere;
  CORS is wide open. Endpoints: `POST /v1/attempts`, `POST
  /v1/attempts/:id/submit-extraction`, `POST
  /v1/attempts/:id/still-upload-urls` (pass 2's own signed URLs, minted
  fresh since Supabase's are single-use), `GET /v1/attempts/:id`, `GET
  /v1/attempts?skill=`, `GET /v1/reference-clips?skill=`, `GET
  /v1/reference-band?skill=`, `GET /v1/skills`, `GET /v1/skills/:id/content`
  (instructions + drill catalog + the skill's `laterality` config, which the
  app needs locally to run `analyzeAttempt` on-device). `POST
  /v1/attempts/:id/submit` and the `render_stills_jobs` it used to enqueue
  are gone (ADR 0018) - there is no raw still for anything to hand off.
- **`workers/`** is one plain poll loop (`workers/src/queueLoop.ts`) against
  pgmq via Supabase's hosted Queues feature (`QueueStore`, `supabase-js`
  against `public.queue_send` / `queue_read` / `queue_archive` - no separate
  Postgres connection needed). Those wrappers exist so queue access does not
  depend on the Queues dashboard toggle, which `0006_queues.sql`'s header still
  describes as required and which a hosted deployment proved to be a silent
  job-dropping failure when off - see
  [ADR 0019](decisions/0019-queue-access-without-postgrest-schema-exposure.md).
  Enabling the `pgmq` extension is still a prerequisite of
  `supabase/migrations/0006_queues.sql`. `coachWorker.ts` is the only consumer left
  (`evaluate_jobs`) and touches Storage not at all as of ADR 0018 - it
  produces a diff and a coaching call, nothing else.
- **`app/`** talks only to `api/` over HTTP - no Supabase client, no anon
  key. This is what makes skipping auth clean rather than a hack: the app
  never needed direct database access in the first place, `api/` (holding
  the service key server-side) was always meant to be the only thing with
  real access once auth exists too. It also renders progressively (ADR
  0013) - `AttemptView`'s `extraction`/`stillUrls` populate at
  `'analyzing'`, `diffs`/`coachOutput` only at `'complete'`, and the app
  shows each half as soon as its own data exists rather than waiting for
  both.
- **Extraction AND rendering both happen on-device now** (ADR 0015, ADR
  0018) - `app/modules/pose-extractor` for attempts, `mac-reference-harness/`
  for reference clips; `pipeline/src/overlay.ts` decides overlay geometry
  once, consumed by `OverlayRenderer.swift` on the phone and
  `scripts/renderAnnotatedFrame.ts` (node-canvas) on a Mac. Neither `api/`
  nor `workers/` runs a pose model or draws a pixel any more - `mocapWorker.ts`
  is deleted outright (see the flow above), not merely repurposed.
  `extractor/` (Python) and `scripts/browserExtraction.ts` still exist with
  no production caller - kept deprecated/as an oracle respectively, not
  deleted (see ADR 0015 and each file's own header).

## Storage buckets

Two buckets, both private (signed URL or the service-role key required to
read; see `supabase/migrations/0004_storage_access_scoping.sql`, which
supersedes every policy in `0002_storage_policies.sql`). A third,
`attempt-stills`, existed between ADR 0015 and ADR 0018 for the raw
per-phase stills a worker used to render; it is gone now (migration `0011`
drops its policy/function/queue - see `docs/decisions/0018-on-device-overlay-rendering.md`
for the "needs-human, not yet applied" caveat, and
`scripts/dropAttemptStillsBucket.ts` for the bucket removal itself, which
has to go through the Storage API rather than raw SQL).

| Bucket | Path convention |
|---|---|
| `video-clips` | `<skill>/<role>/<filename>` - e.g. `basketball-free-throw/reference/free-throw-back.mp4`. Reference clip videos only as of ADR 0015 - an attempt row still gets a `storage_path` value (the column is `not null`) but nothing ever uploads an object there, since the attempt video stays on-device and is never needed server-side at all. Reads are scoped to the owning user, with reference clips readable by any signed-in user. |
| `rendered-frames` | `<skill>/<pose_extraction_id>/<phase>.png` - finished skeleton-overlay stills, regenerable from a `pose_extractions` row at any time via `scripts/renderExtractionStills.ts`. As of ADR 0018 the app writes here directly, twice per attempt: the base skeleton right after on-device analysis, then the same still re-drawn with a flaw callout once coaching lands (`upsert: true` on the signed upload URL, since the second write overwrites the first). The app only ever gets these paths as signed upload URLs `api/` minted - it never builds one itself. |

None are client-writable: every upload uses the service-role key or a
signed upload URL minted with it.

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
| `npm run ingest-references-ios [skillId]` | **The production reference-ingestion path (ADR 0015).** `scripts/reference-inbox/<skill>/*.mp4` -> Supabase -> on-device (iOS Simulator) extraction via `mac-reference-harness/` -> re-derive the skill's band. |
| `npm run ingest-references [skillId]` | Same inbox/upload/band-rebuild flow, Python extraction instead. Deprecated (ADR 0015) - kept for Travis/comparison. |
| `npm run rebuild-band -- [skillId]` | Re-derives a skill's `reference_bands` row from whatever `pose_extractions` already exist, without ingesting anything new. |
| `npm run analyze-attempt -- [label] [--dry-run]` | Runs the full live-attempt path (validity → phases → metrics → diff → `coach`'s real Claude call, automatic fallback if no key/on error) against a downloaded clip via the deprecated Python path; persists rows and renders stills unless `--dry-run`. A dev-loop rehearsal of the Python path, not what the app runs today. |
| `npm run laterality-report [skillId]` | Scores every candidate `LateralitySignal` against a skill's ground-truth clips (real + mirrored) and recommends which to declare - see "Testing" below and GitHub issue #37. Read-only, no DB/network access. |
| `npm run seed-references` / `download-references` / `extract-references` / `server` | Older, pre-inbox-workflow tooling (`downloads/`-folder based, Python/browser extraction) - superseded by the `ingest-references*` commands above for new work. |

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
  CODE, it checks a skill's `content/skills/basketball-free-throw.json` DATA against real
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
- **#12's original accuracy question (Python vs. browser/WASM) is moot** -
  neither is the production path anymore (ADR 0015). The equivalent live
  question is on-device (iOS) vs. Python parity, answered in
  `ondevice-parity-findings.md`.
- **pgmq/pgmq queues deployed anywhere but this Supabase project's own
  Postgres** and **real horizontal scaling of `coachWorker.ts`, the one
  worker left** - it runs as a single local process today.
- **Realtime push to the phone** - the app polls `api/` instead; Realtime
  needs an RLS-scoped signed-in user to subscribe as, which doesn't exist
  without auth.
- **A physical iPhone.** Every on-device number so far comes from the iOS
  Simulator on Apple Silicon (a valid CPU-accuracy proxy, not a latency or
  GPU-delegate proxy) - see ADR 0015's "Revisit when". This is also why
  [ADR 0018](decisions/0018-on-device-overlay-rendering.md)'s
  `OverlayRenderer.swift` has never drawn a pixel outside a typecheck -
  attempt-vs-reference visual parity on a real screen remains issue #44's
  one open acceptance criterion.
