# Architecture

Record a video of someone attempting a physical skill (five are implemented:
basketball free throw, golf iron swing, tennis forehand, tennis one-handed
backhand, volleyball spike - one `content/skills/*.json` each); a pose model
tracks their joints, and the pipeline compares the measured form against a
gold-standard reference, frame by frame, producing a structured diff a
coaching layer can turn into feedback.

**New here? Read [`SYSTEM-MAP.md`](SYSTEM-MAP.md) first** - the same system as
diagrams (components, one attempt's lifecycle, pipeline stages, package
layers, attempt status). This file is the detailed reference behind it.

**Current scope: pipeline, coaching, data layer, API/workers, and an Expo iOS
app, hosted, with anonymous accounts only.** `coach/` makes a real Claude call
(falls back to a deterministic stand-in automatically). `api/` + `workers/`
run two ways: locally as a plain Fastify server and poll loop with no auth,
and **hosted as two Supabase Edge Functions** (`api`, `coach-worker`) where
every request carries an anonymous Supabase Auth session and is rate-limited
per user (`docs/DEPLOYMENT.md`). **Pose extraction runs on-device** via the
official MediaPipe iOS SDK - the same Swift code for both jobs, on the phone
for attempts and in the iOS Simulator on a Mac for reference clips (ADR 0015).
See "API, workers, and the app" below and
`docs/decisions/0010-api-workers-interim-scope.md` for what else is interim
vs. real.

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
skill-registry/     Loads and validates content/skills/*.json (loadSkill,
                    listSkillIds), plus which reference clip a skill displays.
                    Bundled into the Edge Functions at build time.
reference-bands/    rebuildReferenceBand - re-derives a skill's
                    reference_bands row from stored extractions.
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
api/                HTTP surface for the app - classifies a clip's sport,
                    creates attempts, accepts on-device extraction results
                    (re-analysing them with pipeline's analyzeAttempt before
                    saving), enqueues jobs, serves reads with signed media
                    URLs attached. Data access only through SupabaseStore/
                    QueueStore. Hosted wrapper: api/src/edgeHandler.ts.
workers/            The coaching job: evaluateJob.ts (evaluate_jobs ->
                    coaching feedback only). Locally coachWorker.ts polls the
                    queue; hosted, the coach-worker Edge Function runs one
                    message per invocation. Renders nothing and touches
                    Storage not at all (ADR 0018) - the phone draws and
                    uploads both overlay passes itself.
app/                Expo React Native frontend ("Skill Issue"). Extracts +
                    validates a clip on-device before any network call; talks
                    to api/ for everything else - no Supabase client, no anon
                    key. Against the hosted API it holds an anonymous session
                    the API issues (/v1/auth/anonymous). Screen structure,
                    theme tokens and how to run it: app/README.md.
devtools/           Standing local tools for human QA (e.g. devtools/review,
                    a stage-by-stage pipeline debugger - re-derives every
                    pipeline stage for a stored clip, or runs a fresh upload
                    through the real pipeline live over SSE).
supabase/           migrations/ (SQL, the Supabase CLI's layout; hosted ones
                    applied by scripts/hostingMigrations.ts), functions/ (thin
                    Deno entry points for the api and coach-worker Edge
                    Functions, built by scripts/buildEdgeFunctions.ts), and
                    config.toml.
content/            skills/*.json - one file per skill (frame signals, phases,
                    metrics, laterality config, instructions, drill catalog),
                    loaded via skill-registry's loadSkill/listSkillIds.
youtube-harvest/    A pinned yt-dlp, nothing else; the harvest logic is
                    scripts/harvestYoutubeClips.ts.
docs/               This file + SYSTEM-MAP.md (current-system diagrams) +
                    PIPELINE.md (pose-analysis implementation guide) +
                    DEPLOYMENT.md + design/ (earlier v2 target diagrams) +
                    decisions/ (ADRs).
```

Each of `pipeline`, `coach`, `supabase-client`, `reference-bands`,
`skill-registry`, `scripts`, `api`, `workers`, `app`, and everything under
`devtools/` is an npm workspace (see root `package.json`). `content/` and
`supabase/` are plain directories, not workspaces.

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
by the signed-in user. The hosted API still uses the service key, but
constructs a `SupabaseStore` scoped to the caller's anonymous Supabase Auth
user: it stamps `video_clips.user_id` on new attempts and filters every
attempt read, history list and coaching-memory lookup to that owner. Attempts
created through the local API (no auth) keep `user_id = null`. See
`docs/superpowers/specs/2026-07-29-rls-policies-design.md`, `docs/DEPLOYMENT.md`
and `STATE.md` for what's actually been verified live.

```
video_clips          - what the clip IS (metadata, storage location, role)
pose_extractions      - what was EXTRACTED from it (same shape, reference or attempt)
reference_bands        - the AGGREGATE derived from every reference extraction for a skill
attempt_evaluations     - the COMPARISON result for one attempt against a band
```

- **`video_clips`** - `id, skill, role ('reference'|'attempt'), label, storage_path, user_id, session_id, processing_status, processing_error, created_at` (plus `source` and `generation`, from `0007_reference_source.sql`). `label` is a human-readable identifier and is only ever set for `role='reference'` (enforced by a check constraint). `storage_path` is the real file location for a `role='reference'` row; for `role='attempt'` it's a well-formed but never-written placeholder as of ADR 0015 (`storage_path` is `not null`, and the video it would name stays on-device permanently) - known debt, not a bug, see ARCHITECTURE.md's "API, workers, and the app" and STATE.md. `user_id` is the owning anonymous Supabase Auth user for attempts created through the hosted API, `null` otherwise; `session_id` is still unused. `processing_status` (`pending`/`processing`/`analyzing`/`complete`/`invalid`/`error`, `0005_attempt_processing_status.sql`) is only meaningful for `role='attempt'` rows - it's the single source of truth `api/`'s `GET /v1/attempts/:id` polls, written by `api/` (create, submit-extraction - hosted, inside the `submit_extraction_and_enqueue` RPC) and the coach worker (`complete`/`error`, hosted inside `complete_attempt_evaluation`), so a caller never has to infer status by checking whether `pose_extractions`/`attempt_evaluations` rows exist yet.

- **`pose_extractions`** - `id, clip_id, fps, canonical_yaw_degrees, shooting_side, side_corrected, key_frames, features, landmarks, dtw_confidence, created_at`. **One row per (clip, extraction run), not one row per clip.** Re-running extraction (e.g. after improving the pose model or feature logic) inserts a new row against the same `clip_id` rather than overwriting the old one - extraction history is preserved. Callers wanting "the current extraction" for a clip take the most recent row (`SupabaseStore.getLatestPoseExtraction` / `getLatestPoseExtractionsForSkill`). `features` (the six `ContractMetrics`) is the same shape whether the extraction came from a reference clip or a live attempt - this is what makes the two trivially diffable. `landmarks` is the raw per-frame `FrameLandmarks[]`, including undetected frames.

- **`reference_bands`** - `id, skill (unique), metrics, source_extraction_ids, updated_at`. **One row per skill, not one per camera angle.** `metrics` is a `ToleranceProfile` (`pipeline/src/types.ts`) built by `buildToleranceProfile` (`pipeline/src/diff.ts`) over every reference clip's current `features`, regardless of which camera angle each clip was filmed from. `source_extraction_ids` records exactly which `pose_extractions` rows contributed, for traceability. Each metric's band is mean ± a clamped multiple of the clips' standard deviation (`aggregateToleranceBand`, `docs/PIPELINE.md` §7). Adding a reference clip means dropping it in `scripts/reference-inbox/<skill>/` and running `npm run ingest-references-ios`, which re-aggregates and upserts this same row via `reference-bands`' `rebuildReferenceBand`.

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

The real end-to-end loop. It runs hosted (two Supabase Edge Functions, see
`docs/DEPLOYMENT.md`) and locally (plain Fastify + a poll loop, no auth); the
steps are the same in both. `docs/SYSTEM-MAP.md` § 2 draws it as a sequence
diagram, and `docs/decisions/0010-api-workers-interim-scope.md` records what
is a deliberate stand-in vs. the eventual production shape.

Neither the attempt video nor a raw attempt still ever reaches Supabase - only
landmarks and already-rendered JPEGs do
([ADR 0018](decisions/0018-on-device-overlay-rendering.md)):

```
1. App     extracts landmarks on-device (app/modules/pose-extractor). No
            skill is needed for this, which is what lets step 2 happen
            after it.
2. App     POST /v1/clip-classification {4 frames} unless the user picked a
            skill - api/ asks Claude (coach's classifyClip) which sport this
            is. Tennis comes back as a family and the user picks the stroke;
            any failure asks rather than guessing (app/lib/skillDetection.ts).
3. App     GET /v1/reference-band + GET /v1/skills/:id/content, then runs
            pipeline's analyzeAttempt locally. Invalid: shown locally,
            nothing sent.
4. App     POST /v1/attempts {skill}
   api/    creates video_clips (role=attempt, status pending) -> {attemptId}
5. App     POST /v1/attempts/:id/submit-extraction {landmarks}
   api/    re-derives the diff server-side (analyzeAttempt again, never
            trusting the client's) -> invalid: mark 'invalid'. valid: one
            transaction (hosted: the submit_extraction_and_enqueue RPC)
            writes pose_extractions, enqueues evaluate_jobs and marks
            'analyzing'; then mints one signed upload URL per phase straight
            to rendered-frames -> {stillUploadUrls}. Hosted, it also wakes
            the coach-worker function (fire and forget; a pg_cron job
            re-wakes it every 10 s while jobs are visible).
6. App     draws pass 1 on-device (pipeline's buildOverlayPlan ->
            OverlayRenderer.swift, base skeleton only) from the landmarks
            and stills it already has, and PUTs each JPEG to the URLs step 5
            minted, plus an unannotated `<phase>.clean.jpg` for the
            comparison view (POST /v1/attempts/:id/still-upload-urls?clean=1).
            Before drawing, persists this attempt's raw stills + key-frame
            landmarks to Paths.document/pending-stills/<attemptId>/
            (app/lib/pendingStills.ts), since pass 2 needs them and nothing
            server-side can hand them back later.
7. coach worker   evaluate_jobs -> re-derive the diff (alignAndDiff, cheap
                  and pure - not persisted twice) -> generateFeedback() ->
                  write attempt_evaluations -> mark 'complete' (hosted: one
                  complete_attempt_evaluation RPC). Touches Storage not at
                  all.
8. App     polls GET /v1/attempts/:id every ~2s until status is terminal.
            On 'complete' with a coachOutput, POSTs
            /v1/attempts/:id/still-upload-urls for fresh (single-use) upload
            URLs, draws pass 2 on-device - the same still re-drawn with a
            flaw-callout circle around the priority joint coaching named -
            then uploads, and only then clears the persisted inputs
            (app/lib/renderCallout.ts, app/components/CalloutRenderer.tsx).
            A failure here leaves the inputs on disk for the next launch to
            retry, rather than losing the callout.
```

- **`api/`** (Fastify) never touches the database except through
  `SupabaseStore`/`QueueStore`. It does re-run `pipeline`'s `analyzeAttempt`
  on submit - that re-derivation is the reason on-device extraction is safe.
  Locally there is no auth middleware and CORS is open. Hosted,
  `api/src/edgeHandler.ts` sits in front of the same Fastify app: it bounds
  request bodies, verifies the caller's Supabase Auth access token, meters
  `attempt`/`submit`/`classify` against per-user quotas (`consume_api_quota`),
  applies the `API_ALLOWED_ORIGINS` CORS allow-list, and builds an
  owner-scoped `SupabaseStore` per request. Endpoints: `POST
  /v1/auth/anonymous`, `POST /v1/auth/refresh` (hosted only), `POST
  /v1/clip-classification`, `POST /v1/attempts`, `POST
  /v1/attempts/:id/submit-extraction`, `POST
  /v1/attempts/:id/still-upload-urls` (pass 2's and the clean stills' own
  signed URLs, minted fresh since Supabase's are single-use), `GET
  /v1/attempts/:id`, `GET /v1/attempts/:id/frames` (key-frame image
  landmarks, for the results comparison), `GET /v1/attempts?skill=`, `GET
  /v1/reference-clips?skill=`, `GET /v1/reference-band?skill=`, `GET
  /v1/skills`, `GET /v1/skills/:id/content` (instructions + drill catalog +
  the skill's definition and `laterality` config, which the app needs
  locally to run `analyzeAttempt` on-device), `GET
  /v1/skills/:id/reference-frames`, `POST /v1/me/delete-data`
  (`docs/PRIVACY.md`), `GET /health`.
- **`workers/`** holds one job, `evaluateJob.ts`, with two runners. Locally,
  `coachWorker.ts` is a plain poll loop (`workers/src/queueLoop.ts`) against
  pgmq. Hosted, the `coach-worker` Edge Function accepts a wake request
  authorized by `COACH_WORKER_SECRET` and processes one message within a
  90-second deadline (Claude call capped at 70 s, queue visibility 120 s, at
  most 3 deliveries before the attempt is marked `error`). Both reach pgmq
  through `QueueStore`, which calls `public.queue_send` / `queue_read` /
  `queue_archive` so queue access does not depend on the Queues dashboard
  toggle - a hosted deployment proved that toggle to be a silent
  job-dropping failure when off, see
  [ADR 0019](decisions/0019-queue-access-without-postgrest-schema-exposure.md).
  Enabling the `pgmq` extension is still a prerequisite of
  `supabase/migrations/0006_queues.sql`.
- **`app/`** talks only to `api/` over HTTP - no Supabase client, no anon
  key. Against a hosted API URL it obtains an anonymous session from
  `/v1/auth/anonymous`, keeps the access token in memory and the refresh
  token in SecureStore (sessionStorage on web) - see `app/README.md`. It also
  renders progressively (ADR 0013) - `AttemptView`'s `extraction`/`stillUrls`
  populate at `'analyzing'`, `diffs`/`coachOutput` only at `'complete'`, and
  the app shows each half as soon as its own data exists rather than waiting
  for both.
- **Extraction AND rendering both happen on-device** (ADR 0015, ADR
  0018) - `app/modules/pose-extractor` for attempts, `mac-reference-harness/`
  for reference clips; `pipeline/src/overlay.ts` decides overlay geometry
  once, consumed by `OverlayRenderer.swift` on the phone and
  `scripts/renderAnnotatedFrame.ts` (node-canvas) on a Mac. Neither `api/`
  nor `workers/` runs a pose model or draws a pixel. `extractor/` (Python)
  and `scripts/browserExtraction.ts` still exist with no production caller -
  kept deprecated/as an oracle respectively, not deleted (see ADR 0015 and
  each file's own header).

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
| `rendered-frames` | `<skill>/<pose_extraction_id>/<phase>.jpg` - finished skeleton-overlay stills (JPEG quality 0.8, longest edge capped at 1280 px), plus `<phase>.clean.jpg`, the same frame unannotated, which the results comparison view draws its own overlay on. Overlay stills are regenerable from a `pose_extractions` row at any time via `scripts/renderExtractionStills.ts`. As of ADR 0018 the app writes here directly, twice per attempt: the base skeleton right after on-device analysis, then the same still re-drawn with a flaw callout once coaching lands (`upsert: true` on the signed upload URL, since the second write overwrites the first). The app only ever gets these paths as signed upload URLs `api/` minted - it never builds one itself. |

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
performs, constructed with `role: 'service'` in `scripts/`, `workers/` and `api/` (hosted, the
API's store is additionally scoped to the caller's anonymous user id). A
`role: 'anon'` store sees the same tables/buckets under RLS.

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

- **Real accounts** - hosted users are anonymous Supabase Auth users issued
  by the API (`/v1/auth/anonymous`). There is no Apple/Google sign-in, no
  account recovery or linking, and so no cross-device history. `session_id`
  is still unused. See `docs/decisions/0010-api-workers-interim-scope.md`.
- **#12's original accuracy question (Python vs. browser/WASM) is moot** -
  neither is the production path anymore (ADR 0015). The equivalent live
  question is on-device (iOS) vs. Python parity, answered in
  `ondevice-parity-findings.md`.
- **pgmq queues deployed anywhere but this Supabase project's own
  Postgres**, and measured load on the hosted functions - the hosted
  acceptance run (`scripts/hostedAcceptance.ts`) proves correctness, not
  capacity.
- **Realtime push to the phone** - the app polls `api/` instead.
- **An Android pose extractor** - `app/modules/pose-extractor/android` is an
  empty placeholder module.
- **Full physical-device coverage.** The app has run end to end on a real
  iPhone (a library-picked clip), but the camera path, SecureStore cold start
  and overlay appearance remain open checks (#8), and the GPU delegate is
  unresolved (CPU parity is proven; the Simulator GPU path crashes). Every
  reference-clip number still comes from the iOS Simulator on Apple Silicon -
  see ADR 0015's "Revisit when".
