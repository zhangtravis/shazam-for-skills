-- Unified pose-processing schema. One shared shape for "what the pipeline
-- learned from a video," whether the video is a curated reference clip or
-- a live user attempt - see docs/ARCHITECTURE.md "Data model" for the full
-- reasoning. Four tables, each owning exactly one concept:
--
--   video_clips          - what the clip IS (metadata, storage location, role)
--   pose_extractions      - what was EXTRACTED from it (same shape, ref or attempt)
--   reference_bands        - the AGGREGATE derived from every reference extraction for a skill
--   attempt_evaluations     - the COMPARISON result for one attempt against a band
--
-- RLS is intentionally left disabled on these tables (unlike
-- storage.objects, which ships RLS-enabled with zero policies regardless -
-- see 0002_storage_policies.sql). The anon/publishable key is safe to ship
-- client-side; the service-role/secret key never leaves server-side tooling.

create table if not exists video_clips (
  id uuid primary key default gen_random_uuid(),
  skill text not null,
  role text not null check (role in ('reference', 'attempt')),
  -- Human-readable identifier, reference clips only (enforced below) - e.g.
  -- "free-throw-back". Never overloaded to also serve as the storage path.
  label text,
  storage_path text not null,
  -- Unused today (no auth/session system yet) - present so a future
  -- multi-user or multi-session feature is a data backfill, not a schema
  -- migration.
  user_id uuid,
  session_id uuid,
  created_at timestamptz not null default now(),
  constraint video_clips_label_reference_only check (label is null or role = 'reference')
);

create unique index if not exists video_clips_skill_label_key on video_clips(skill, label) where label is not null;
create index if not exists video_clips_skill_role_idx on video_clips(skill, role);

-- One row per (clip, extraction run) - NOT one row per clip. Re-running
-- extraction with an improved pose model or feature pipeline inserts a new
-- row against the same clip_id rather than overwriting the old one, so
-- extraction history is preserved. Callers that want "the current
-- extraction" for a clip take the most recent row per clip_id (see
-- SupabaseStore.getLatestPoseExtraction in supabase-client).
create table if not exists pose_extractions (
  id uuid primary key default gen_random_uuid(),
  clip_id uuid not null references video_clips(id) on delete cascade,
  fps numeric,
  -- Descriptive metadata from computeCameraOrientation - does NOT gate
  -- which reference data an attempt is compared against (see
  -- pipeline/src/cameraAngle.ts). Useful for QA: a reference clip's
  -- shooting-side detection is inherently less trustworthy from a
  -- back/front view than a side view (docs/PIPELINE.md §4).
  canonical_yaw_degrees numeric,
  shooting_side text check (shooting_side in ('left', 'right')),
  -- Placeholder for a future algorithmic/manual override of the naive
  -- wrist-visibility shooting-side pick. Always false today - no such
  -- correction is implemented yet. See docs/ARCHITECTURE.md's "Known
  -- limitation" note before trusting this field for anything.
  side_corrected boolean not null default false,
  -- {setup, dip, release, followThrough} frame indices.
  key_frames jsonb not null,
  -- The six contract metrics, keyed identically whether this extraction
  -- came from a reference clip or a live attempt - see
  -- pipeline/src/types.ts's ContractMetrics. THE comparable layer.
  features jsonb not null,
  -- Raw per-frame image+world landmarks, including undetected frames.
  landmarks jsonb not null,
  -- {trusted, normalizedCost} from an optional DTW cross-check - nullable,
  -- QA signal only, never load-bearing (see pipeline/src/dtw.ts).
  dtw_confidence jsonb,
  created_at timestamptz not null default now()
);

create index if not exists pose_extractions_clip_id_idx on pose_extractions(clip_id, created_at desc);

-- One row per SKILL, not one row per camera angle - deliberately simpler
-- than the angle-group tolerance bands this replaces. Adding a 5th, 6th,
-- 7th reference clip from any angle just means re-running the aggregation
-- over a longer source_extraction_ids list.
create table if not exists reference_bands (
  id uuid primary key default gen_random_uuid(),
  skill text not null unique,
  -- One ToleranceBand per contract metric - see pipeline/src/types.ts's
  -- ToleranceProfile.
  metrics jsonb not null,
  -- Traceability: which pose_extractions rows contributed to this band.
  source_extraction_ids uuid[] not null,
  updated_at timestamptz not null default now()
);

create table if not exists attempt_evaluations (
  id uuid primary key default gen_random_uuid(),
  pose_extraction_id uuid not null references pose_extractions(id) on delete cascade,
  reference_band_id uuid not null references reference_bands(id),
  -- Explicit, queryable link for progress-note memory recall ("last
  -- session flagged elbow mechanics, this one shows improvement") instead
  -- of something an LLM has to reconstruct from context alone.
  previous_evaluation_id uuid references attempt_evaluations(id),
  diffs jsonb not null,
  coach_output jsonb not null,
  feedback_text text not null,
  created_at timestamptz not null default now()
);

create index if not exists attempt_evaluations_pose_extraction_id_idx on attempt_evaluations(pose_extraction_id);
