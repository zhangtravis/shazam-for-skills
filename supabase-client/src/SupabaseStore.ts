import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { FrameLandmarks, Phases, Side, ToleranceProfile, ContractMetrics, DiffResult } from 'pipeline';
import type { CoachOutput } from 'coach';
import type { AttemptEvaluationRow, ClipRole, ClipSource, DtwConfidence, ExtractionSource, GenerationMetadata, PoseExtractionRow, ProcessingStatus, ReferenceBandRow, SkillId, VideoClipRow } from './types';

export type SupabaseRole = 'anon' | 'service';

export interface SupabaseStoreConfig {
  /** Defaults to `process.env.SUPABASE_URL`. */
  url?: string;
  /** Defaults to `process.env.SUPABASE_PUBLISHABLE_KEY`, falling back to
   * `process.env.SUPABASE_ANON_KEY` - safe to ship client-side. Supabase
   * renamed this key from "anon" to "publishable"; both names are accepted
   * so a project on either generation of keys works unchanged. */
  anonKey?: string;
  /** Defaults to `process.env.SUPABASE_SECRET_KEY` - service-role, NEVER
   * ships client-side. Lives only in server-side tooling and Supabase's own
   * edge-function environment. */
  serviceKey?: string;
}

// Supabase renamed the two API keys: "anon" became "publishable"
// (sb_publishable_...) and "service_role" became "secret" (sb_secret_...).
// Legacy JWT-style keys still work. Accept both names for the client-side
// key so a project on either generation works without editing code - the
// service key only ever had one name here, so it needs no alias.
const PUBLISHABLE_ENV_VARS = ['SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_ANON_KEY'] as const;

function resolveKey(role: SupabaseRole, config: SupabaseStoreConfig): string {
  const key =
    role === 'anon'
      ? (config.anonKey ?? PUBLISHABLE_ENV_VARS.map((name) => process.env[name]).find(Boolean))
      : (config.serviceKey ?? process.env.SUPABASE_SECRET_KEY);
  if (!key) {
    // Name every variable that would have worked, so the fix is obvious
    // rather than requiring a read of this file.
    const envVars = role === 'anon' ? PUBLISHABLE_ENV_VARS.join(' or ') : 'SUPABASE_SECRET_KEY';
    throw new Error(`SupabaseStore: no ${role} key supplied and ${envVars} is not set`);
  }
  return key;
}

/**
 * Generalized Supabase data-access layer - one method per real operation
 * this repo performs (see docs/ARCHITECTURE.md "Data model" for the schema
 * these map onto), not a pipeline-specific wrapper. Server-side tooling
 * constructs this with `role: 'service'`; a future on-device caller would
 * use `role: 'anon'` - both talk to the same tables/buckets under RLS.
 */
export class SupabaseStore {
  private readonly client: SupabaseClient;

  constructor(role: SupabaseRole, config: SupabaseStoreConfig = {}) {
    const url = config.url ?? process.env.SUPABASE_URL;
    if (!url) throw new Error('SupabaseStore: no url supplied and SUPABASE_URL is not set');
    this.client = createClient(url, resolveKey(role, config));
  }

  // ---------------------------------------------------------------- video_clips

  async createVideoClip(input: {
    skill: SkillId;
    role: ClipRole;
    label?: string | null;
    storagePath: string;
    userId?: string | null;
    sessionId?: string | null;
    /** role='attempt' only - api/ sets this to 'pending' at creation time so
     * GET /v1/attempts/:id has a real status to report even before submit
     * enqueues anything. Leave unset for reference clips. */
    processingStatus?: ProcessingStatus;
    /** role='reference' only (migration 0007). 'synthetic' is what the band
     * rebuild filters on, so an ingested generated clip MUST set it - left
     * null it silently never reaches a band. */
    source?: ClipSource | null;
    /** The prompt/cohort/model that produced a synthetic clip. */
    generation?: GenerationMetadata | null;
  }): Promise<VideoClipRow> {
    const { data, error } = await this.client
      .from('video_clips')
      .insert({
        skill: input.skill,
        role: input.role,
        label: input.label ?? null,
        storage_path: input.storagePath,
        user_id: input.userId ?? null,
        session_id: input.sessionId ?? null,
        processing_status: input.processingStatus ?? null,
        source: input.source ?? null,
        generation: input.generation ?? null,
      })
      .select()
      .single();
    if (error) throw new Error(`createVideoClip: ${error.message}`);
    return data;
  }

  /** The only writer of processing_status/processing_error - api/ (marking
   * 'processing' at submit time) and both workers (every other transition).
   * `error` is opaque JSON (a ValidityResult for 'invalid', a caught
   * exception's message for 'error') - this method doesn't interpret it,
   * just persists whatever the caller already decided happened. */
  async updateProcessingStatus(clipId: string, status: ProcessingStatus, error?: unknown): Promise<void> {
    const { error: dbError } = await this.client
      .from('video_clips')
      .update({ processing_status: status, processing_error: error ?? null })
      .eq('id', clipId);
    if (dbError) throw new Error(`updateProcessingStatus(${clipId}, ${status}): ${dbError.message}`);
  }

  /**
   * The single reference clip api/ renders as "the" reference side of every
   * attempt comparison, oldest first. A skill's reference_bands row pools
   * every reference clip's metrics with no single representative (see
   * docs/ARCHITECTURE.md's "Data model" - that pooling is deliberate), so
   * there is no principled "correct" clip to show as video. Oldest-first is
   * a simple, stable, arbitrary choice - the DIFF a user sees is always
   * against the full pooled band regardless of which clip this returns;
   * this only decides which video plays next to theirs. Revisit if a skill
   * ever wants the visually closest-matching clip instead.
   */
  async getPrimaryReferenceClip(skill: SkillId): Promise<VideoClipRow | null> {
    const { data, error } = await this.client
      .from('video_clips')
      .select('*')
      .eq('skill', skill)
      .eq('role', 'reference')
      .order('created_at', { ascending: true })
      .limit(1)
      .maybeSingle();
    if (error) throw new Error(`getPrimaryReferenceClip: ${error.message}`);
    return data;
  }

  async getVideoClips(skill: SkillId, role?: ClipRole): Promise<VideoClipRow[]> {
    let query = this.client.from('video_clips').select('*').eq('skill', skill);
    if (role) query = query.eq('role', role);
    const { data, error } = await query.order('created_at', { ascending: false });
    if (error) throw new Error(`getVideoClips: ${error.message}`);
    return data ?? [];
  }

  async getVideoClipByLabel(skill: SkillId, label: string): Promise<VideoClipRow | null> {
    const { data, error } = await this.client.from('video_clips').select('*').eq('skill', skill).eq('label', label).maybeSingle();
    if (error) throw new Error(`getVideoClipByLabel: ${error.message}`);
    return data;
  }

  async getVideoClipById(id: string): Promise<VideoClipRow | null> {
    const { data, error } = await this.client.from('video_clips').select('*').eq('id', id).maybeSingle();
    if (error) throw new Error(`getVideoClipById: ${error.message}`);
    return data;
  }

  // ---------------------------------------------------------------- pose_extractions

  async createPoseExtraction(input: {
    clipId: string;
    fps: number;
    canonicalYawDegrees: number;
    shootingSide: Side;
    sideCorrected?: boolean;
    keyFrames: Phases;
    features: ContractMetrics;
    landmarks: FrameLandmarks[];
    dtwConfidence?: DtwConfidence;
    /** See migration 0009 / ADR 0015. Optional (not every caller has
     * migrated yet) - omit for the deprecated Python paths rather than
     * guessing; null there is honest, not a bug. */
    extractionSource?: ExtractionSource;
  }): Promise<PoseExtractionRow> {
    const { data, error } = await this.client
      .from('pose_extractions')
      .insert({
        clip_id: input.clipId,
        fps: input.fps,
        canonical_yaw_degrees: input.canonicalYawDegrees,
        shooting_side: input.shootingSide,
        side_corrected: input.sideCorrected ?? false,
        key_frames: input.keyFrames,
        features: input.features,
        landmarks: input.landmarks,
        dtw_confidence: input.dtwConfidence ?? null,
        extraction_source: input.extractionSource ?? null,
      })
      .select()
      .single();
    if (error) throw new Error(`createPoseExtraction: ${error.message}`);
    return data;
  }

  /** Most recent extraction for one clip - "current" per the versioning
   * design (see supabase/migrations/0001_schema.sql's own comment). */
  async getLatestPoseExtraction(clipId: string): Promise<PoseExtractionRow | null> {
    const { data, error } = await this.client
      .from('pose_extractions')
      .select('*')
      .eq('clip_id', clipId)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw new Error(`getLatestPoseExtraction: ${error.message}`);
    return data;
  }

  async getPoseExtractionById(id: string): Promise<PoseExtractionRow | null> {
    const { data, error } = await this.client.from('pose_extractions').select('*').eq('id', id).maybeSingle();
    if (error) throw new Error(`getPoseExtractionById: ${error.message}`);
    return data;
  }

  /** The current (most recent) extraction for every clip of a skill/role -
   * used to build a reference_bands row from every reference clip, or to
   * list a skill's attempt history. Dedupes client-side since a "distinct
   * on clip_id, newest first" query isn't expressible through the
   * supabase-js query builder. */
  async getLatestPoseExtractionsForSkill(skill: SkillId, role: ClipRole): Promise<Array<PoseExtractionRow & { clip: VideoClipRow }>> {
    const clips = await this.getVideoClips(skill, role);
    if (clips.length === 0) return [];
    const { data, error } = await this.client
      .from('pose_extractions')
      .select('*')
      .in('clip_id', clips.map((c) => c.id))
      .order('created_at', { ascending: false });
    if (error) throw new Error(`getLatestPoseExtractionsForSkill: ${error.message}`);

    const clipById = new Map(clips.map((c) => [c.id, c]));
    const latestByClipId = new Map<string, PoseExtractionRow>();
    for (const row of data ?? []) {
      if (!latestByClipId.has(row.clip_id)) latestByClipId.set(row.clip_id, row);
    }
    return [...latestByClipId.values()].map((row) => ({ ...row, clip: clipById.get(row.clip_id)! }));
  }

  // ---------------------------------------------------------------- reference_bands

  /** One row per skill - upserts on the `skill` unique constraint, so
   * re-aggregating after adding a reference clip updates the same row
   * rather than creating a duplicate. */
  async upsertReferenceBand(input: { skill: SkillId; metrics: ToleranceProfile; sourceExtractionIds: string[] }): Promise<ReferenceBandRow> {
    const { data, error } = await this.client
      .from('reference_bands')
      .upsert(
        { skill: input.skill, metrics: input.metrics, source_extraction_ids: input.sourceExtractionIds, updated_at: new Date().toISOString() },
        { onConflict: 'skill' },
      )
      .select()
      .single();
    if (error) throw new Error(`upsertReferenceBand: ${error.message}`);
    return data;
  }

  async getReferenceBand(skill: SkillId): Promise<ReferenceBandRow | null> {
    const { data, error } = await this.client.from('reference_bands').select('*').eq('skill', skill).maybeSingle();
    if (error) throw new Error(`getReferenceBand: ${error.message}`);
    return data;
  }

  // ---------------------------------------------------------------- attempt_evaluations

  async createAttemptEvaluation(input: {
    poseExtractionId: string;
    referenceBandId: string;
    previousEvaluationId?: string | null;
    diffs: DiffResult;
    coachOutput: CoachOutput;
    feedbackText: string;
  }): Promise<AttemptEvaluationRow> {
    const { data, error } = await this.client
      .from('attempt_evaluations')
      .insert({
        pose_extraction_id: input.poseExtractionId,
        reference_band_id: input.referenceBandId,
        previous_evaluation_id: input.previousEvaluationId ?? null,
        diffs: input.diffs,
        coach_output: input.coachOutput,
        feedback_text: input.feedbackText,
      })
      .select()
      .single();
    if (error) throw new Error(`createAttemptEvaluation: ${error.message}`);
    return data;
  }

  /**
   * Most recent attempt_evaluations row for a skill, joined through
   * pose_extractions -> video_clips to filter by skill and
   * role = 'attempt' - used both for the progress-note memory beat and to
   * populate a new evaluation's `previous_evaluation_id`.
   */
  async getLatestAttemptEvaluationForSkill(skill: SkillId): Promise<AttemptEvaluationRow | null> {
    const { data, error } = await this.client
      .from('attempt_evaluations')
      .select('*, pose_extractions!inner(clip_id, video_clips!inner(skill, role))')
      .eq('pose_extractions.video_clips.skill', skill)
      .eq('pose_extractions.video_clips.role', 'attempt')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw new Error(`getLatestAttemptEvaluationForSkill: ${error.message}`);
    return data;
  }

  async getAttemptEvaluationById(id: string): Promise<AttemptEvaluationRow | null> {
    const { data, error } = await this.client.from('attempt_evaluations').select('*').eq('id', id).maybeSingle();
    if (error) throw new Error(`getAttemptEvaluationById: ${error.message}`);
    return data;
  }

  /** The evaluation for ONE specific extraction - NOT "latest for skill".
   * api/'s GET /v1/attempts/:id needs this: getLatestAttemptEvaluationForSkill
   * only ever returns the single most recent evaluation across the whole
   * skill, which is wrong for every attempt except the newest one. Ordered
   * + limited defensively even though createAttemptEvaluation is 1:1 with
   * an extraction today - cheap insurance against that ever changing. */
  async getAttemptEvaluationByExtractionId(extractionId: string): Promise<AttemptEvaluationRow | null> {
    const { data, error } = await this.client
      .from('attempt_evaluations')
      .select('*')
      .eq('pose_extraction_id', extractionId)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw new Error(`getAttemptEvaluationByExtractionId: ${error.message}`);
    return data;
  }

  /** The latest attempt_evaluations row per clip for a skill, newest first -
   * the listing counterpart to `getLatestAttemptEvaluationForSkill`. Used by
   * the review devtool and by api/'s GET /v1/attempts to browse attempt
   * history - each row already carries its OWN diffs/coach_output, so a
   * caller building a per-attempt view from this list should use that
   * directly rather than re-deriving via getAttemptEvaluationByExtractionId
   * per row.
   *
   * One clip CAN have more than one evaluation row - pgmq redelivers a
   * message if the worker holding it dies before archiving (crash, kill,
   * restart mid-processing), and reprocessing writes a new row rather than
   * upserting. Confirmed live: 7 of 14 clips in the real project had two
   * evaluations each, which surfaced as a React "two children with the same
   * key" crash once the app started using `video_clips.id` as a list key -
   * every caller of this method assumes one row per clip, so dedup belongs
   * here, not in each caller. Fetches a wider page than `limit` before
   * deduping (rather than deduping post-`.limit()`, which could silently
   * return fewer than `limit` distinct clips when duplicates land inside
   * the page) - cheap at today's volumes, revisit if this table gets large
   * enough for that widening to matter. */
  async listAttemptEvaluationsForSkill(skill: SkillId, limit = 50): Promise<AttemptEvaluationRow[]> {
    const { data, error } = await this.client
      .from('attempt_evaluations')
      .select('*, pose_extractions!inner(clip_id, video_clips!inner(skill, role))')
      .eq('pose_extractions.video_clips.skill', skill)
      .eq('pose_extractions.video_clips.role', 'attempt')
      .order('created_at', { ascending: false })
      .limit(Math.max(limit * 4, 200));
    if (error) throw new Error(`listAttemptEvaluationsForSkill: ${error.message}`);

    const seenClips = new Set<string>();
    const deduped: AttemptEvaluationRow[] = [];
    for (const row of data ?? []) {
      const clipId = (row as unknown as { pose_extractions: { clip_id: string } }).pose_extractions.clip_id;
      if (seenClips.has(clipId)) continue;
      seenClips.add(clipId);
      deduped.push(row);
      if (deduped.length >= limit) break;
    }
    return deduped;
  }

  /** Every distinct skill with at least one video_clips row - drives the
   * review devtool's skill picker without a hardcoded skill list anywhere. */
  async listSkills(): Promise<SkillId[]> {
    const { data, error } = await this.client.from('video_clips').select('skill');
    if (error) throw new Error(`listSkills: ${error.message}`);
    return [...new Set((data ?? []).map((r) => r.skill as SkillId))].sort();
  }

  // ---------------------------------------------------------------- storage

  async ensureBucket(bucket: string): Promise<void> {
    const { data: buckets, error: listError } = await this.client.storage.listBuckets();
    if (listError) throw new Error(`ensureBucket: ${listError.message}`);
    if (buckets?.some((b) => b.name === bucket)) return;
    const { error: createError } = await this.client.storage.createBucket(bucket, { public: false });
    if (createError) throw new Error(`ensureBucket: ${createError.message}`);
  }

  async uploadObject(bucket: string, path: string, body: Blob | ArrayBuffer | Buffer, contentType: string): Promise<void> {
    const { error } = await this.client.storage.from(bucket).upload(path, body, { contentType, upsert: true });
    if (error) throw new Error(`uploadObject(${bucket}/${path}): ${error.message}`);
  }

  /** For the phone-uploads-directly-to-Storage step in docs/design/README.md's
   * system diagram - api/ mints this with the service key, the app PUTs the
   * raw video bytes straight to the returned URL, the service key itself
   * never reaches the client. The returned URL already carries its
   * one-time token; no separate auth step needed on the PUT. */
  async createSignedUploadUrl(bucket: string, path: string): Promise<string> {
    const { data, error } = await this.client.storage.from(bucket).createSignedUploadUrl(path);
    if (error) throw new Error(`createSignedUploadUrl(${bucket}/${path}): ${error.message}`);
    return data.signedUrl;
  }

  async downloadObject(bucket: string, path: string): Promise<ArrayBuffer> {
    const { data, error } = await this.client.storage.from(bucket).download(path);
    if (error) throw new Error(`downloadObject(${bucket}/${path}): ${error.message}`);
    return data.arrayBuffer();
  }

  /** Used by coachWorker.ts to drop an attempt's uploaded video once
   * processing finishes (ADR 0014) - nothing server-side reads
   * `video-clips/<attempt path>` again after that (landmarks/stills/
   * coaching text all persist separately). Never call this on a REFERENCE
   * clip's video - those are the permanent gold-standard asset, not
   * transient upload scratch, and this method doesn't know or enforce that
   * distinction itself; the caller owns getting the path right. Storage's
   * own `remove` doesn't error on an already-missing object, so this is
   * safe to call more than once for the same path. */
  async deleteObject(bucket: string, path: string): Promise<void> {
    const { error } = await this.client.storage.from(bucket).remove([path]);
    if (error) throw new Error(`deleteObject(${bucket}/${path}): ${error.message}`);
  }

  async createSignedUrl(bucket: string, path: string, ttlSeconds: number): Promise<string> {
    const { data, error } = await this.client.storage.from(bucket).createSignedUrl(path, ttlSeconds);
    if (error) throw new Error(`createSignedUrl(${bucket}/${path}): ${error.message}`);
    return data.signedUrl;
  }

  /** Recursively empties and deletes a bucket - used for one-time cleanup
   * of a retired bucket, not part of any regular application flow. Lists
   * depth-first since `storage.list()` only returns one level at a time. */
  async deleteBucketEntirely(bucket: string): Promise<void> {
    const allPaths: string[] = [];
    const walk = async (prefix: string) => {
      const { data, error } = await this.client.storage.from(bucket).list(prefix, { limit: 1000 });
      if (error) throw new Error(`deleteBucketEntirely(${bucket}): list ${prefix || '/'}: ${error.message}`);
      for (const entry of data ?? []) {
        const fullPath = prefix ? `${prefix}/${entry.name}` : entry.name;
        // A folder placeholder has no `id`/`metadata`; a real object does.
        if (entry.id === null) await walk(fullPath);
        else allPaths.push(fullPath);
      }
    };
    await walk('');
    if (allPaths.length > 0) {
      const { error } = await this.client.storage.from(bucket).remove(allPaths);
      if (error) throw new Error(`deleteBucketEntirely(${bucket}): remove: ${error.message}`);
    }
    const { error: deleteError } = await this.client.storage.deleteBucket(bucket);
    if (deleteError) throw new Error(`deleteBucketEntirely(${bucket}): deleteBucket: ${deleteError.message}`);
  }
}
