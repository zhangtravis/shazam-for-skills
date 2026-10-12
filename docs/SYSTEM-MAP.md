# System map

How the app (**Skill Issue**) turns a phone video of a free throw, golf swing, tennis stroke or
volleyball spike into per-phase coaching. Written for an engineer who knows what the product does
and has never opened this repo. Picture first, detail by link.

This is the **current** system. `docs/design/README.md` holds the earlier v2 *target* diagrams,
kept for their reasoning. `docs/ARCHITECTURE.md` is the detailed reference: every column, every
route, every known limitation. When this page and the code disagree, the code wins. Then fix this
page in the same commit, since nothing checks a diagram automatically.

Snapshot: `main`, 2026-10-11.

## The short version

- **The phone does pose extraction.** The official MediaPipe iOS Software Development Kit (SDK)
  runs in a Swift native module. The video never leaves the device. Only joint landmarks and
  finished JPEG stills are uploaded ([ADR 0015](decisions/0015-on-device-ios-extraction.md),
  [ADR 0018](decisions/0018-on-device-overlay-rendering.md)).
- **One pure TypeScript package does all the math.** `pipeline/` has no filesystem, network or
  Node imports, so the same code runs on the phone, in both Edge Functions and on a Mac.
- **The server never trusts the phone's result.** The phone analyses first so a bad clip fails
  instantly and offline. The application programming interface (API) then re-runs the same
  analysis on the uploaded landmarks before anything is saved.
- **A movement is a JSON file.** `content/skills/<id>.json` declares the per-frame signals, how to
  find each phase, the metrics, tolerances, filming instructions and drills. Five ship today.
- **"Good form" is a measured band.** Curated pro clips go through the same Swift extractor (in
  the iOS Simulator). Each metric's band is mean ± a clamped multiple of the standard deviation
  across those clips.
- **Coaching is a separate async job.** A Postgres message queue (pgmq) feeds a worker that sends
  the diff to Claude with a strict tool schema. If Claude fails, it writes deterministic fallback
  text instead.

## 1. Components and how they talk

Code runs in three places: the iPhone, a Supabase project (two Edge Functions plus Postgres,
Storage and Auth), and a developer's Mac for offline reference-data work. Claude is the only
external service.

```mermaid
flowchart LR
    subgraph Phone["iPhone · app/"]
        UI["Record + Sessions screens<br/>Expo React Native"]
        PE["PoseExtractor native module<br/>Swift · MediaPipe Tasks Vision"]
        PL["pipeline, bundled JS<br/>analyzeAttempt · buildOverlayPlan"]
        OR["OverlayRenderer.swift<br/>skeleton + flaw-callout JPEGs"]
        UI -->|"video file"| PE
        PE -->|"33 landmarks per frame"| PL
        PL -->|"phases + overlay plan"| OR
    end

    subgraph Supabase["Supabase project, hosted"]
        API["api · Edge Function<br/>Fastify routes behind a fetch adapter<br/>anonymous auth · quotas<br/><b>re-runs analyzeAttempt</b><br/>mints signed URLs"]
        CW["coach-worker · Edge Function<br/>one evaluate_jobs message per call<br/>alignAndDiff → generateFeedback"]
        AUTH["Auth<br/>anonymous users · JWT"]
        DB[("Postgres<br/>video_clips · pose_extractions<br/>reference_bands · attempt_evaluations<br/>pgmq evaluate_jobs · RPCs · RLS<br/>pg_cron wake every 10 s")]
        ST["Storage, private<br/>video-clips · rendered-frames"]
    end

    CLAUDE["Claude API<br/>claude-sonnet-5<br/>forced tool call"]

    subgraph Mac["Mac · offline tooling, run by a person"]
        INBOX["scripts/reference-inbox/<br/>curated .mp4 clips"]
        ING["scripts/ingestReferencesIOS.ts"]
        HAR["mac-reference-harness<br/>iOS Simulator, same Swift file"]
        ARC["pipeline<br/>analyzeReferenceClip"]
        RB["reference-bands<br/>rebuildReferenceBand"]
        INBOX --> ING --> HAR --> ARC --> RB
    end

    UI -->|"HTTPS + Bearer JWT:<br/>landmarks, polls"| API
    API -.->|"signed URLs, results"| UI
    OR -->|"PUT stills to a<br/>signed upload URL"| ST
    API -->|"verify token"| AUTH
    API -->|"RPC"| DB
    API -->|"classifyClip: which sport?"| CLAUDE
    API -->|"wake, HTTP POST"| CW
    DB -->|"job"| CW
    CW -->|"evaluation"| DB
    CW -->|"generateFeedback"| CLAUDE
    ING -->|"upload clip + reference stills"| ST
    RB -->|"upsert band"| DB
```

Solid arrows are requests or writes; the dashed arrow is a response. Stills go from the phone
straight to Storage on a signed URL, so no image passes through the API. The Mac lane is the only
writer of `reference_bands`, the yardstick every attempt is measured against.

| Component | Where it lives | What it owns |
|---|---|---|
| iOS app (Skill Issue) | `app/` | Capture, on-device extraction and analysis, drawing both overlay passes, uploading stills, polling, the results UI. Talks only to `api`; no Supabase client, no service key. |
| PoseExtractor module | `app/modules/pose-extractor` | Expo Native Module in Swift. `PoseExtractionHarness.swift` runs MediaPipe Pose Landmarker; `OverlayRenderer.swift` draws stills. The Android module is an empty placeholder. |
| api | `api/` → `supabase/functions/api` | Every HTTP route (Fastify). Hosted, `api/src/edgeHandler.ts` does auth, quotas, CORS and body limits, then injects into the same Fastify app used locally. |
| coach-worker | `workers/` → `supabase/functions/coach-worker` | Consumes `evaluate_jobs`, re-derives the diff, calls `coach`, writes `attempt_evaluations`. Draws nothing, never touches Storage. |
| Postgres | `supabase/migrations/` | Four tables, the pgmq queue and its `public.queue_*` wrappers, transactional RPCs, per-user quotas, Row Level Security (RLS), pg_cron jobs. |
| Storage | paths built only in `supabase-client/src/paths.ts` | `video-clips` holds reference videos only. `rendered-frames` holds stills for references and attempts. Both private; reads use signed URLs. |
| Reference ingestion | `scripts/`, `mac-reference-harness/` | Turns curated clips into `pose_extractions` rows and a rebuilt band. Shares the app's Swift file by path, so references and attempts are measured by the identical instrument. |
| Claude | `coach/` | Two calls: `classifyClip` (which sport is this?) from the API, `generateFeedback` (diff to coaching) from the worker. |

## 2. One attempt, start to finish

The upload handler in `app/app/index.tsx`, then `api/src/routes/attempts.ts` and
`workers/src/evaluateJob.ts`.

```mermaid
sequenceDiagram
    autonumber
    participant P as Phone
    participant A as api
    participant D as Postgres + pgmq
    participant S as Storage
    participant W as coach-worker
    participant C as Claude

    Note over P: 1 · on the phone
    P->>P: extract landmarks (Swift, MediaPipe)
    P->>A: POST /v1/clip-classification (4 frames)
    A->>C: classifyClip, forced tool call
    C-->>A: sport, or not sure
    A-->>P: skill id, or ask the user (tennis: which stroke?)
    P->>A: GET /v1/reference-band + /v1/skills/:id/content
    A-->>P: tolerance profile + skill definition
    P->>P: analyzeAttempt. Invalid: show the reason, stop. Nothing is sent.

    Note over P,D: 2 · create and submit
    P->>A: POST /v1/attempts {skill}
    A->>D: insert video_clips (pending)
    P->>A: POST /v1/attempts/:id/submit-extraction {landmarks}
    A->>A: re-run analyzeAttempt server-side
    A->>D: RPC submit_extraction_and_enqueue<br/>extraction + job + status, one transaction
    A-->>P: one signed upload URL per phase
    A-)W: wake (fire and forget)
    P->>S: PUT clean stills + pass 1 (skeleton) JPEGs

    Note over D,C: 3 · coaching, async
    W->>D: read job, features, band, last evaluation
    W->>C: generateFeedback(diff)
    C-->>W: CoachOutput JSON
    W->>D: RPC complete_attempt_evaluation (complete)

    Note over P,S: 4 · results
    loop every ~2 s until complete, invalid or error
        P->>A: GET /v1/attempts/:id
    end
    A-->>P: diffs, coaching, signed still URLs
    P->>A: POST /v1/attempts/:id/still-upload-urls
    P->>S: PUT pass 2 (flaw callout) JPEGs
```

If the wake request is lost, a pg_cron job wakes the worker every 10 seconds while jobs are
visible. If Claude fails or times out (70 s), the worker writes deterministic fallback coaching
marked `source: fallback`.

Why it has this shape:

- **Extraction comes before skill choice.** Landmarks do not depend on the skill, so the app
  extracts once, then asks which sport this is. Tennis comes back as a family and the user taps
  forehand or backhand, which resumes without re-extracting.
- **The upload is checkpointed.** Frames, analysis, attempt id and upload URLs are cached as they
  arrive, so a network failure retries from the last step instead of re-running a multi-minute
  extraction.
- **Stills are drawn twice.** Pass 1 (plain skeleton) uploads right away so results show
  something early. Pass 2 redraws the same still with a circle on the joint coaching named.
  Pass-2 inputs are saved under `pending-stills/` on the phone so an app restart can finish the
  job. The clean stills (`<phase>.clean.jpg`, no skeleton) feed the side-by-side comparison view.
- **Results render progressively.** At `analyzing` the attempt view already has phases and
  stills; diffs and coaching appear at `complete`. There is no Realtime push yet; the app polls.

## 3. Inside the pipeline

`pipeline/` has two entry points that share almost every stage. `analyzeAttempt` judges a user's
clip and can refuse it. `analyzeReferenceClip` measures a curated clip offline. Both produce the
same metric shape, which is what makes a user's number directly comparable to the band.

```mermaid
flowchart LR
    subgraph Attempt["analyzeAttempt: every user clip, on the phone and again in the api"]
        direction LR
        A1["Canonicalize<br/>drop glitch frames,<br/>rotate to body frame"] --> A2["Laterality<br/>which arm or leg works<br/>(skill config)"]
        A2 --> A3{{"Validity gates<br/>no person · sideways ·<br/>side too close to call"}}
        A3 --> A4["Features<br/>per-frame signals<br/>named in skill JSON"]
        A4 --> A5["Phases<br/>skill's strategy finds<br/>each key frame"]
        A5 --> A6{{"Motion gates<br/>facing camera · phase<br/>order · arm raise"}}
        A6 --> A7["Metrics<br/>one number per metric<br/>at its phase's frame"]
    end

    A3 -.->|reject| INV["InvalidAttempt {reason, message}<br/>app explains how to re-record"]
    A6 -.->|reject| INV
    A7 --> DIFF["alignAndDiff<br/>in band / above / below<br/>→ coach"]

    subgraph Reference["analyzeReferenceClip: offline, once per reference clip"]
        direction LR
        R1["Reference clips<br/>curated pro footage"] --> R2["Same code:<br/>canonicalize → laterality →<br/>features → phases → metrics"]
        R2 --> R3["rebuildReferenceBand<br/>pool clips, drop<br/>coin-flip laterality"]
        R3 --> R4[("reference_bands<br/>mean ± spread per metric")]
    end

    R4 -->|"the band"| DIFF
```

Hexagons can reject the clip. The order is deliberate: the gross validity checks run before the
laterality-confidence check, so an empty clip says "no person" rather than "can't tell which arm".
Each band is mean ± K·SD, never narrower than the metric's hand-authored `tolerance` and never
wider than its `ceiling` (`aggregateToleranceBand` in `pipeline/src/diff.ts`). A band from fewer
than 3 clips therefore falls back to the authored width and is marked low confidence. The math and
its traps: `docs/PIPELINE.md`.

### What a skill file declares

Every stage above reads its configuration from `content/skills/<id>.json`, loaded and validated
by `skill-registry`. The pipeline holds the vocabulary (measurement functions, phase strategies);
the JSON picks from it. How to add one: `.claude/skills/adding-a-movement/SKILL.md`.

| Field | Purpose |
|---|---|
| `laterality` | How to pick the working side: `dominant_limb` (by a kinematic signal such as wrist excursion or elbow angular velocity) or `stance_handedness` (golf). |
| `frameSignals` | Named per-frame series, each computed by a pipeline measurement function (`elbowAngle`, `wristYImage`, `hipCenterHeightImage`, ...). |
| `phases` | Each key frame and the strategy that finds it, with parameters. Strategy families: `shot.ts`, `swing.ts`, `stroke.ts`, `spike.ts`, plus generic ones in `strategies.ts`. |
| `metrics` | Which signal to read at which phase, its unit, tolerance, and a `whyItMatters` line that grounds the coaching. |
| `validity` | Opt-in gates: must face the camera, required phase order, which signal proves an arm raise. |
| `instructions`, `drillCatalog` | Filming guidance shown in the app; the only drills Claude may recommend. |
| `referenceView`, `displayReferenceLabel` | Expected camera view, and which reference clip the results screen shows beside the user's still. |

| Skill | Phases | Metrics | Phase detector |
|---|---|---|---|
| `basketball-free-throw` | setup, dip, release, followThrough | 6 | `shot_*` + generic |
| `golf-iron-swing` | address, top, impact, finish | 5 | `swing_*` |
| `tennis-forehand` | ready, backswingTop, contact, finish | 4 | `stroke_*_v2` |
| `tennis-backhand-one-handed` | ready, backswingTop, contact, finish | 2 | `stroke_*_v2` |
| `volleyball-spike` | plant, contact | 5 | `spike_*` |

Skill JSON is bundled into the API at build time and served to the app. An older app can
therefore meet a skill that names a measurement it does not have; `findUnsupportedSkillFeatures`
catches that before extraction and the app says "Update the app".

## 4. Packages and the import rule

The repo is an npm workspace. Libraries are layered so imports only point down, or sideways
within a layer. The bottom layer is pure so it can run in four runtimes.

```mermaid
flowchart TB
    subgraph Runtimes["Runtimes: things that execute"]
        direction LR
        APP["app<br/>Expo iOS client<br/><b>imports pipeline only</b>"]
        APIP["api<br/>→ supabase/functions/api"]
        WRK["workers<br/>→ supabase/functions/coach-worker"]
        SCR["scripts<br/>ingest, deploy, verify,<br/>prune, replay CLIs"]
        DEV["devtools/review<br/>stage-by-stage debugger"]
    end
    subgraph DataAccess["Data access"]
        direction LR
        SC["supabase-client<br/>SupabaseStore · QueueStore · paths.ts<br/>the only Supabase access"]
        RBP["reference-bands<br/>rebuild a skill's band"]
    end
    subgraph Domain["Domain"]
        direction LR
        CONTENT[/"content/skills/*.json<br/>5 movements, as data"/]
        REG["skill-registry<br/>load + validate skill JSON"]
        COACH["coach<br/>Claude prompt, schema, fallback<br/>clip classifier"]
        CONTENT --> REG
    end
    subgraph Core["Core"]
        PIPE["pipeline<br/>pure TypeScript pose math<br/>no filesystem, network or Node APIs"]
    end
    Runtimes --> DataAccess --> Domain --> Core
```

| Package | Imports |
|---|---|
| `pipeline` | nothing from the workspace |
| `coach`, `skill-registry` | `pipeline` |
| `supabase-client` | `pipeline`, `coach` (types) |
| `reference-bands` | `pipeline`, `supabase-client` |
| `api`, `workers` | `pipeline`, `coach`, `skill-registry`, `supabase-client` |
| `scripts` | all of the libraries above |
| `devtools/review` | `pipeline`, `coach`, `skill-registry`, `supabase-client`, `scripts` |
| `app` | `pipeline` only |

Hosted builds live in `supabase/functions/`: thin Deno entry files that import `api/src` and
`workers/src`, bundled by `scripts/buildEdgeFunctions.ts`.

Other directories: `mac-reference-harness/` (production; Xcode app run in the iOS Simulator by
`scripts/iosExtraction.ts`), `extractor/` (deprecated Python extractor kept for comparison;
`devtools/review`'s live run still uses it), `youtube-harvest/` (pinned `yt-dlp` only).

## 5. Data

Four tables, each owning one concept. Extraction is append-only: re-running extraction inserts a
new row, so improving the coach means re-grading old attempts, not re-extracting them. Columns:
`docs/ARCHITECTURE.md` § Data model.

| Table | One row per | Holds |
|---|---|---|
| `video_clips` | clip (reference or attempt) | skill, role, owner, `processing_status`. For attempts `storage_path` is a placeholder: the video is never uploaded. |
| `pose_extractions` | extraction run of a clip | fps, side, phase key frames, metric values (`features`), raw landmarks quantized to 4 decimals. |
| `reference_bands` | skill | Per-metric band (low, high, confidence) plus the extraction ids that built it. |
| `attempt_evaluations` | graded attempt | diffs, the full `CoachOutput`, and `previous_evaluation_id`, which links to the user's last attempt at that skill so coaching can mention progress. |

`video_clips.processing_status` is the single field the app polls. Nobody infers status from
which rows exist.

```mermaid
stateDiagram-v2
    [*] --> pending: POST /v1/attempts
    pending --> analyzing: hosted, submit_extraction_and_enqueue
    pending --> processing: local API only
    processing --> analyzing: extraction saved + job queued
    pending --> invalid: api's re-analysis rejects the clip
    analyzing --> complete: coach-worker writes the evaluation
    analyzing --> error: 3 failed deliveries or timeout
    complete --> [*]
    invalid --> [*]
    error --> [*]
```

A repeated submit returns the saved extraction instead of creating a second one, and a late
invalid submit cannot overwrite an attempt that is already analyzing or complete. Both rules live
in the RPC, inside one transaction.

Storage: `video-clips/<skill>/reference/<file>` holds reference videos.
`rendered-frames/<skill>/<pose_extraction_id>/<phase>.jpg` holds overlay stills (and
`<phase>.clean.jpg` the unannotated frame), capped at 1280 px and JPEG quality 0.8. No bucket has
a client write policy: every upload uses the service key or a signed URL it minted.

## 6. Local versus hosted

| | Local development | Hosted (production) |
|---|---|---|
| API | `npm start --workspace api`: plain Fastify, no auth | Edge Function `api`: anonymous Supabase Auth, per-user quotas, owner-scoped reads |
| Worker | `workers/src/coachWorker.ts`, a poll loop | Edge Function `coach-worker`, woken per job plus a 10 s pg_cron fallback |
| Database | the same hosted Supabase project; scripts use the service key in `scripts/.env` | same |
| App | `expo start --web` to review sessions; new extraction needs an iOS development build | EAS build on a device. Swift changes reach a phone only through a new EAS build of committed code. |
| Deploy | n/a | `npm run deploy-hosted --workspace scripts`: builds from a clean worktree of `origin/main`, runs the gates, applies hosting migrations, deploys both functions, runs acceptance. See `docs/DEPLOYMENT.md`. |

## 7. Rules the code depends on

- **Keep `pipeline/` pure.** One Node import there breaks the phone and the Edge Functions.
- **Measure references and attempts with the same instrument.** A band only means something if
  both numbers came from the same extractor. Browser and Python extraction disagreed by more than
  a band width before this was enforced (ADR 0012, ADR 0015).
- **Go through `SupabaseStore` / `QueueStore`.** Tests fail on Supabase access anywhere else, and
  on any unprojected read of landmark rows (egress cost).
- **Re-analyse references before deploying pipeline changes.** The API re-derives attempts with
  new code but bands come from stored phases; `deploy-hosted` refuses to ship if they drift.
- **Prefer real-clip tests.** `pipeline/test/fixtures/real-clip-*.json` are captured landmark
  series with verified phase indices; synthetic tests cannot catch a change that is only wrong on
  noisy data. `npm test --workspace pipeline` is the main gate; CI is disabled during the MVP.

## 8. Known gaps

- Anonymous accounts only: no Apple or Google sign-in, no recovery or cross-device history.
- No Realtime push; the app polls. No Android pose extractor.
- Thin bands: basketball pools 2 clips and volleyball 3, below the 5-clip floor in ADR 0011.
- Hosted load is unmeasured; acceptance tests prove correctness only.

What is true today: `STATE.md`. What just changed: the newest `SESSION-NOTES.md` entry.

## Where to start reading code

1. `pipeline/src/analyzeAttempt.ts`: the stage list, with the reasoning for its order.
2. `content/skills/tennis-forehand.json`: a complete skill definition.
3. `app/app/index.tsx`: the upload handler, which follows section 2 step by step.
4. `api/src/routes/attempts.ts` and `workers/src/evaluateJob.ts`: the server half.
5. `supabase-client/src/SupabaseStore.ts`: every database and storage operation, one method each.
6. `docs/PIPELINE.md` before changing any measurement.
