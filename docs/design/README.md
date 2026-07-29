# Design diagrams

Three panels describing the v2 architecture, plus the original whiteboard they came from.

**These are point-in-time artifacts, not the spec.** When a diagram and
`docs/ARCHITECTURE.md` or `docs/decisions/` disagree, the docs win — a picture can go stale
silently and nobody notices, which is exactly why the reasoning lives in ADRs instead of here.

Each diagram is stored as Mermaid source, which GitHub renders inline. That keeps them
**diffable**: a change shows up in `git diff` and gets reviewed in the PR, rather than a picture
going quietly out of date.

> **Diagram images pending.** These panels were drawn in draw.io from the Mermaid below.
> The exported PNGs are not committed yet — see "Editing these" at the bottom. The Mermaid
> renders on its own, so nothing here depends on them.

---

## 1. System architecture

Two queues, two worker pools. The split is load-bearing: pose extraction is CPU-bound and runs
10–60s, the Claude call is I/O-bound and runs about three seconds. Fused, a slow extraction
blocks every coach call behind it.

Step 9 is not an arrow — it happens inside the MoCap worker: canonicalize → laterality →
validity → features → phases → metrics, all through `pipeline/`.

```mermaid
flowchart LR
    Phone["Phone
    Expo thin client"]

    subgraph SB["Supabase"]
        Auth["Auth
        Apple / Google"]
        Storage["Storage
        video-clips · rendered-frames"]
        DB[("Postgres
        4 tables · RLS by user_id")]
        Q1{{"pgmq: extract_jobs"}}
        Q2{{"pgmq: evaluate_jobs"}}
    end

    API["API
    TypeScript"]
    MoCap["MoCap Worker
    TypeScript ×N"]
    Extract["Pose Extractor
    Python · MediaPipe + ffmpeg"]
    Coach["Coach Worker
    TypeScript ×N"]
    Claude["Claude API
    claude-sonnet-5"]

    Phone -->|"1 · sign in, get JWT"| Auth
    Phone -->|"2 · POST /v1/attempts"| API
    API -->|"attempt_id + signed upload URL"| Phone
    Phone -->|"3 · PUT video, direct"| Storage
    Phone -->|"4 · POST /submit"| API
    API -->|"5 · enqueue"| Q1

    Q1 -->|"6 · pull"| MoCap
    Storage -->|"7 · download clip"| MoCap
    MoCap <-->|"8 · video to landmarks
    + annotated video"| Extract
    MoCap -->|"10 · upload overlay + stills"| Storage
    MoCap -->|"11 · insert pose_extractions"| DB
    MoCap -->|"12 · enqueue"| Q2

    Q2 -->|"13 · pull"| Coach
    DB -->|"14 · extraction + band
    + previous evaluation"| Coach
    Coach -->|"16 · diff to feedback"| Claude
    Coach -->|"17 · insert attempt_evaluations"| DB

    DB -.->|"18 · Realtime push"| Phone
```

### What changed from the original whiteboard

| Change | Why |
|---|---|
| Removed the "send results back to be rendered" return path | Replaced by a Realtime subscription; the phone subscribes to its own row at submit time and workers just write to Postgres |
| Both message queues moved inside Supabase | They are pgmq — Postgres tables, not separate infrastructure |
| Video uploads Phone → Storage directly | Proxying video through the API means holding large files in memory and eating request timeouts |
| Authentication moved inside Supabase | It is Supabase Auth, not a service we run |
| MoCap service split into MoCap Worker (TS) + Pose Extractor (Python) | See [ADR 0002](../decisions/0002-python-only-for-the-extractor.md) |
| "API Gateway" is now "API (TypeScript)" | It reuses `supabase-client` rather than duplicating the data layer |

---

## 2. MoCap video processing pipeline

```mermaid
flowchart TD
    subgraph PY["Pose Extractor — Python"]
        A["Video input"] --> B["Normalize
        ffmpeg: 720p, fix rotation, const fps"]
        B --> C["MediaPipe Pose Landmarker"]
        C --> D["Annotated video render
        same decode pass"]
    end

    subgraph TS["pipeline/ — TypeScript"]
        E["Canonicalize
        rotate world landmarks to canonical frame"]
        F["Laterality resolution
        kinematic, per-skill model"]
        G["Validity gate
        reject degenerate input"]
        H["Feature extraction
        joint angles, world-space"]
        I["Key event detection
        setup / dip / release / follow-through"]
        J["Metrics
        the six contract metrics"]
        K["Diff vs tolerance band"]
        E --> F --> G --> H --> I --> J --> K
    end

    subgraph CW["Coach Worker — TypeScript"]
        L["Claude call
        per-phase feedback, drills, progress note"]
    end

    C --> E
    K --> L
```

### What changed

- **`Normalize` inserted before MediaPipe.** Fixes iPhone rotation metadata and downscales
  first. The single biggest lever on processing latency, since pose cost scales with pixels.
- **`Laterality resolution` and `Validity gate` inserted.** Validity already exists in the
  code. Laterality replaces visibility-based side detection — see
  [ADR 0003](../decisions/0003-laterality-model.md).
- **"Rotation estimation & alignment" became `Canonicalize`** and now runs *after* extraction,
  on world landmarks rather than on video. See
  [ADR 0005](../decisions/0005-canonicalization.md).
- **"Feedback/overlay" split in two.** The overlay render moved to the **front**, inside the
  extractor, because that is where decoded frames already exist. Only feedback stays at the end.

**Why that last one matters:** decoding video is the most expensive step in the job. Rendering
the overlay in the same pass as pose detection means decoding once. Leaving them fused at the
tail would force a second full decode of every clip.

---

## 3. Database schema

Full DDL in [`supabase/migrations/`](../../supabase/migrations/), which is the only thing that
should ever touch the database. The diagram is a flattened picture including columns that are
planned but not yet migrated.

```mermaid
erDiagram
    video_clips ||--o{ pose_extractions : "one clip, many runs"
    pose_extractions ||--o{ attempt_evaluations : "graded by"
    reference_bands ||--o{ attempt_evaluations : "compared against"
    attempt_evaluations ||--o| attempt_evaluations : "previous_evaluation_id"

    video_clips {
        uuid id PK
        text skill
        text role "reference | attempt"
        text label "reference clips only"
        text storage_path
        uuid user_id FK "NEW: RLS scope"
        text source "NEW: real | synthetic"
        text cohort "NEW: sex + age band"
        timestamptz created_at
    }

    pose_extractions {
        uuid id PK
        uuid clip_id FK
        numeric fps
        numeric canonical_yaw_degrees
        text shooting_side
        text laterality_override "CHANGED from side_corrected"
        jsonb canonical_frame "NEW: rotation applied"
        jsonb key_frames "phase frame indices"
        jsonb features "the six contract metrics"
        jsonb landmarks "raw per-frame"
        jsonb dtw_confidence
        timestamptz created_at
    }

    reference_bands {
        uuid id PK
        text skill UK "CHANGED: now UNIQUE with cohort"
        text cohort UK "NEW"
        jsonb metrics "ToleranceProfile"
        uuid_array source_extraction_ids "traceability"
        timestamptz updated_at
    }

    attempt_evaluations {
        uuid id PK
        uuid pose_extraction_id FK
        uuid reference_band_id FK
        uuid previous_evaluation_id FK "memory chain"
        jsonb diffs
        jsonb coach_output
        text feedback_text
        timestamptz created_at
    }
```

Two relationships worth reading off the diagram:

- **`video_clips ||--o{ pose_extractions`** — one clip, *many* extraction runs. This is the
  append-only design, and it is why improving the coach means re-grading old attempts instead
  of re-extracting them.
- **`attempt_evaluations` points at itself** via `previous_evaluation_id` — the memory chain
  behind progress notes.

### Planned changes not yet migrated

| Table | Change |
|---|---|
| `video_clips` | `+ user_id` (populated), `+ source`, `+ cohort` |
| `pose_extractions` | `side_corrected` → `laterality_override`, `+ canonical_frame` |
| `reference_bands` | `UNIQUE(skill)` → `UNIQUE(skill, cohort)`, `+ cohort` |
| all four | RLS policies scoped by `user_id` |

The `reference_bands` uniqueness change is the load-bearing one: it turns "one set per combo
category (male/female × kids/teens/adults)" from a future rewrite into a data-population task.

---

## Original whiteboard

The design session that started v2 (2026-07-28) is superseded by the three panels above. Most
notably it routed results back through the queue, had the phone uploading video through the API
gateway, and showed the message queues as separate infrastructure rather than as pgmq inside
Postgres. Image pending alongside the others.

---

## Editing these

Diagrams are drawn in [draw.io](https://app.diagrams.net). To re-import a Mermaid block:
`Arrange → Insert → Advanced → Mermaid`. For the schema, `Arrange → Insert → Advanced → SQL`
gives proper entity boxes with one row per column.

**When adding the exported images**, drop them in this directory as
`system-architecture.png`, `mocap-pipeline.png`, `database-schema.png`, and
`original-whiteboard-2026-07-28.png`, then add an `![...](...)` line under each heading and
delete the "Diagram images pending" note at the top.

**Export as "PNG + XML"** (Advanced options in draw.io's export dialog) rather than plain PNG.
The draw.io source gets embedded in the file, so anyone can drag the PNG back into draw.io and
keep editing. A plain PNG has to be redrawn from scratch.

**If a diagram and the Mermaid here disagree, fix both in the same commit.** The whole reason
the source lives here is that an image can drift without anyone noticing.
