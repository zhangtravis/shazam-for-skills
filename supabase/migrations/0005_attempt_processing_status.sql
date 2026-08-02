-- Lets a caller ask "how far did this attempt get, and did it fail?" without
-- inferring status by checking whether pose_extractions/attempt_evaluations
-- rows exist yet - fragile, and ambiguous with the append-only "latest row
-- wins" design those tables already use (0001_schema.sql).
--
-- Only meaningful for role='attempt' rows - reference clips stay null
-- forever (same convention as label's reference-only rule, not enforced by
-- a constraint here either). Nullable and defaulted, so this is purely
-- additive: nothing that reads video_clips today breaks.
--
-- Lifecycle a row moves through, written by api/ and workers/
-- (see docs/decisions/0010-api-workers-interim-scope.md):
--   pending -> processing -> analyzing -> complete
--                         \-> invalid   (validity gate rejected the clip)
--                          \-> error    (an unexpected failure; see processing_error)

alter table video_clips
  add column if not exists processing_status text
    check (processing_status in ('pending', 'processing', 'analyzing', 'complete', 'invalid', 'error')),
  add column if not exists processing_error jsonb;

create index if not exists video_clips_processing_status_idx on video_clips(processing_status) where role = 'attempt';
