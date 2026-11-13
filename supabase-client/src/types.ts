import type { FrameLandmarks, Phases, Side, ToleranceProfile, ContractMetrics, DiffResult } from 'pipeline';
import type { CoachOutput } from 'coach';

/** e.g. "basketball-free-throw" - used as-is in the API, storage paths, and
 * every table's `skill` column. Never invent a second slug for the same skill. */
export type SkillId = string;

export type ClipRole = 'reference' | 'attempt';

/**
 * Lifecycle a role='attempt' row moves through - written by api/ and
 * workers/, read by api/'s GET /v1/attempts/:id for polling (see
 * docs/decisions/0010-api-workers-interim-scope.md). Always null for
 * role='reference' rows.
 */
export type ProcessingStatus = 'pending' | 'processing' | 'tracking' | 'analyzing' | 'complete' | 'invalid' | 'error';

/** One progress report from the GPU tracker: its current stage and how far
 * through the whole job it is, 0 to 1. */
export interface TrackingProgress {
  stage: string;
  fraction: number;
  reportedAt: string;
}

export interface VideoClipRow {
  id: string;
  skill: SkillId;
  role: ClipRole;
  /** Human-readable identifier, reference clips only (e.g.
   * "free-throw-back") - always null for role === 'attempt'. */
  label: string | null;
  storage_path: string;
  user_id: string | null;
  session_id: string | null;
  processing_status: ProcessingStatus | null;
  /** Set only when processing_status is 'invalid' (validity gate's
   * ValidityResult) or 'error' (a caught exception's message) - null
   * otherwise, including for reference clips. */
  processing_error: unknown | null;
  /** When the GPU tracker was started on this clip (migration 20261112120000). */
  tracking_started_at: string | null;
  /** The GPU tracker's latest progress while `tracking` (migration 20261113120000);
   * null before its first report, and for every clip tracked before progress existed. */
  tracking_progress: TrackingProgress | null;
  /** Where a reference clip came from (migration 0007). Null means
   * unclassified - notably the 8 clips seeded from scripts/downloads/, which
   * ADR 0011 says cannot define correct form. The band rebuild filters on
   * this, so null is what keeps them out without a backfill. */
  source: ClipSource | null;
  /** Prompt + model + date for a synthetic clip. With ADR 0011's validation
   * gates dropped, prompt iteration is the only quality loop that exists, so
   * "which prompt produced the clips in this band" has to stay answerable. */
  generation: GenerationMetadata | null;
  created_at: string;
}

export type ClipSource = 'synthetic' | 'real';

export interface GenerationMetadata {
  prompt?: string;
  cohort?: string;
  model?: string;
  generatedAt?: string;
  [key: string]: unknown;
}

export interface DtwConfidence {
  trusted: boolean;
  normalizedCost: number;
}

/**
 * One row per (clip, extraction run) - the same shape whether `clip_id`
 * points at a reference clip or a user attempt. Re-running extraction with
 * an improved pipeline inserts a new row rather than overwriting the old
 * one - always take the most recent row per `clip_id` as "current" (see
 * `SupabaseStore.getLatestPoseExtraction`).
 */
export interface PoseExtractionRow {
  id: string;
  clip_id: string;
  fps: number | null;
  /** Descriptive metadata only - does not gate which reference data this
   * extraction is compared against. See pipeline's `orientationToYawDegrees`. */
  canonical_yaw_degrees: number | null;
  shooting_side: Side | null;
  /** Always false today - no automatic/manual shooting-side correction is
   * implemented yet. Placeholder field for future work. */
  side_corrected: boolean;
  key_frames: Phases;
  /** The six contract metrics - THE comparable layer between a reference
   * extraction and an attempt extraction. */
  features: ContractMetrics;
  landmarks: FrameLandmarks[];
  dtw_confidence: DtwConfidence | null;
  /** Which extractor produced this row - see migration 0009 and
   * docs/decisions/0015-on-device-ios-extraction.md. Null on every row
   * written before that migration (all Python, not backfilled). */
  extraction_source: ExtractionSource | null;
  /** Object path in the private `tracks` bucket; null for on-device rows. */
  tracks_path: string | null;
  /** Phase name -> video time in ms, for seeking the stored video. */
  phase_seek_ms: Record<string, number> | null;
  tracker_version: string | null;
  gpu_seconds: number | null;
  created_at: string;
}

export type ExtractionSource = 'python' | 'ios_ondevice' | 'gpu_server';

/** One row per skill (not per camera angle) - the aggregate of every
 * reference clip's `features` for that skill. */
export interface ReferenceBandRow {
  id: string;
  skill: SkillId;
  metrics: ToleranceProfile;
  source_extraction_ids: string[];
  updated_at: string;
}

export interface AttemptEvaluationRow {
  id: string;
  pose_extraction_id: string;
  reference_band_id: string;
  /** Links to this skill's prior attempt_evaluations row, if any - powers
   * progress-note memory recall as an explicit, queryable chain instead of
   * something an LLM reconstructs from context alone. */
  previous_evaluation_id: string | null;
  diffs: DiffResult;
  coach_output: CoachOutput;
  feedback_text: string;
  created_at: string;
}
