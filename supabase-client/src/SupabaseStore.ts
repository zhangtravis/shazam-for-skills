import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { quantizeLandmarks, type FrameLandmarks, type Landmark, type Phase, type Phases, type Side, type ToleranceProfile, type ContractMetrics, type DiffResult } from 'pipeline';
import type { CoachOutput } from 'coach';
import type { AttemptEvaluationRow, ClipRole, ClipSource, DtwConfidence, ExtractionSource, GenerationMetadata, PoseExtractionRow, ProcessingStatus, ReferenceBandRow, SkillId, TrackingProgress, VideoClipRow } from './types';
import { RENDERED_FRAMES_BUCKET, TRACKS_BUCKET, VIDEO_CLIPS_BUCKET, renderedFramePath, cleanFramePath, tracksPath } from './paths';

export type SupabaseRole = 'anon' | 'service';

export interface SupabaseStoreConfig {
  /** Defaults to `process.env.SUPABASE_URL`. */
  url?: string;
  userId?: string;
  abortSignal?: AbortSignal;
  /** Defaults to `process.env.SUPABASE_PUBLISHABLE_KEY`, falling back to
   * `process.env.SUPABASE_ANON_KEY` - safe to ship client-side. Supabase
   * renamed this key from "anon" to "publishable"; both names are accepted
   * so a project on either generation of keys works unchanged. */
  anonKey?: string;
  /** Defaults to `process.env.SUPABASE_SECRET_KEY` - service-role, NEVER
   * ships client-side. Lives only in server-side tooling and Supabase's own
   * edge-function environment. */
  serviceKey?: string;
  landmarksCache?: LandmarksCache;
}

// Supabase renamed the two API keys: "anon" became "publishable"
// (sb_publishable_...) and "service_role" became "secret" (sb_secret_...).
// Legacy JWT-style keys still work. Accept both names for the client-side
// key so a project on either generation works without editing code - the
// service key only ever had one name here, so it needs no alias.
const PUBLISHABLE_ENV_VARS = ['SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_ANON_KEY'] as const;

/**
 * Every `pose_extractions` column except `landmarks`.
 *
 * `landmarks` is the raw per-frame image+world coordinates for the whole
 * clip - measured at **2.73 MB for a 600-frame extraction**, against 0.6 KB
 * for everything else in the row. Selecting it costs ~957ms per row versus
 * ~177ms without, and nothing in `api/` reads it: the attempt and
 * reference-clip views need only phases, metrics, side, fps and yaw.
 *
 * `GET /v1/attempts?skill=...&limit=50` fetched the full row TWICE per
 * attempt and died with "canceling statement due to statement timeout".
 * Postgres TOASTs the column out of line, so the row is cheap to FIND and
 * expensive to RETURN - which is why an index does not help and only the
 * projection does.
 */
export const POSE_EXTRACTION_SUMMARY_COLUMNS =
  'id, clip_id, fps, canonical_yaw_degrees, shooting_side, side_corrected, key_frames, features, dtw_confidence, extraction_source, tracks_path, phase_seek_ms, tracker_version, gpu_seconds, created_at';

/** How many landmark rows one query may ask for. Three keeps the response
 * near 3 MB even for long clips, which is comfortably inside the statement
 * timeout; fourteen at once was not (2026-09-17). */
const LANDMARK_FETCH_CHUNK = 3;

/** A `pose_extractions` row as the read paths see it - everything except the
 * multi-megabyte `landmarks` array. Deliberately a distinct type from
 * `PoseExtractionRow`: a caller that needs landmarks must not be handed one
 * of these and discover the field is missing at runtime. */
export type PoseExtractionSummary = Omit<PoseExtractionRow, 'landmarks'>;

/**
 * Landmarks are raw instrument output and never change once written (see
 * `updatePoseExtractionAnalysis`), so an extraction id is a permanent cache
 * key for them. Injected rather than implemented here because this package
 * also runs inside Supabase Edge, which has no filesystem - `scripts/` and
 * `devtools/` supply a disk-backed one. Without a cache, every full-row read
 * re-downloads ~0.9-3 MB per extraction, and dev tooling that re-reads every
 * reference clip on each run was a large share of this project's PostgREST
 * egress.
 */
export interface LandmarksCache {
  get(extractionId: string): FrameLandmarks[] | undefined;
  set(extractionId: string, landmarks: FrameLandmarks[]): void;
}

/** An attempt evaluation with the clip it belongs to already resolved. The
 * query behind `listAttemptEvaluationsForSkill` joins through
 * `pose_extractions` to filter by skill, so the clip id is already in the
 * response - carrying it here saves the caller one lookup per row. */
export type AttemptEvaluationWithClip = AttemptEvaluationRow & { clipId: string };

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
  private readonly userId?: string;
  private readonly config: SupabaseStoreConfig;

  constructor(role: SupabaseRole, config: SupabaseStoreConfig = {}) {
    const url = config.url ?? process.env.SUPABASE_URL;
    if (!url) throw new Error('SupabaseStore: no url supplied and SUPABASE_URL is not set');
    this.config = config;
    this.userId = config.userId;
    if (this.userId && !/^[0-9a-f-]{36}$/i.test(this.userId)) throw new Error('Invalid userId');
    this.client = createClient(url, resolveKey(role, config), {
      auth: { persistSession: false, autoRefreshToken: false },
      ...(config.abortSignal ? { global: { fetch: (input, init) => fetch(input, { ...init, signal: config.abortSignal }) } } : {}),
    });
  }

  private authClient(): SupabaseClient {
    return createClient(this.config.url ?? process.env.SUPABASE_URL!, resolveKey('anon', this.config), {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(10_000) }) },
    });
  }

  async createAnonymousSession(): Promise<{ access_token: string; refresh_token: string; expires_at: number }> {
    const { data, error } = await this.authClient().auth.signInAnonymously();
    if (error || !data.session) throw Object.assign(new Error(error?.message ?? 'Auth returned no session'), { statusCode: error?.status === 429 ? 429 : 503 });
    return { access_token: data.session.access_token, refresh_token: data.session.refresh_token, expires_at: data.session.expires_at! };
  }

  async refreshSession(refreshToken: string): Promise<{ access_token: string; refresh_token: string; expires_at: number }> {
    const { data, error } = await this.authClient().auth.refreshSession({ refresh_token: refreshToken });
    if (error || !data.session) throw Object.assign(new Error(error?.message ?? 'Auth returned no session'), { statusCode: error?.status && error.status < 500 && error.status !== 429 ? 401 : 503 });
    return { access_token: data.session.access_token, refresh_token: data.session.refresh_token, expires_at: data.session.expires_at! };
  }

  async verifyAccessToken(token: string): Promise<string | null> {
    const { data, error } = await this.client.auth.getUser(token);
    if (error) {
      if (error.status && error.status >= 400 && error.status < 500 && error.status !== 429) return null;
      throw new Error(`verifyAccessToken: ${error.message}`);
    }
    return data.user?.id ?? null;
  }

  /**
   * Removes an anonymous identity entirely: its quota rows (no foreign key
   * puts them there) and the auth user itself. Its DATA is a separate
   * operation - `deleteAllDataForUser` - because deleting someone's attempts
   * and retiring the identity that owns them are different requests.
   *
   * Used by `scripts/hostedAcceptance.ts` to clean up after itself: it signs
   * in twice against the live project on every run, and those accounts would
   * otherwise accumulate forever as monthly-active users.
   */
  async deleteUserAccount(userId: string): Promise<void> {
    const { error: quotaError } = await this.client.from('api_quota_windows').delete().eq('user_id', userId);
    if (quotaError) throw new Error(`deleteUserAccount(${userId}): quota rows: ${quotaError.message}`);
    const { error } = await this.client.auth.admin.deleteUser(userId);
    if (error) throw new Error(`deleteUserAccount(${userId}): ${error.message}`);
  }

  /** The action names are the ones `consume_api_quota` knows: anything else
   * raises "Invalid quota input" rather than passing unmetered, so adding one
   * here means adding it to a migration too (20260916120000 added
   * 'classify'). */
  async consumeApiQuota(userId: string, action: 'attempt' | 'submit' | 'classify'): Promise<boolean> {
    const { data, error } = await this.client.rpc('consume_api_quota', { owner_id: userId, quota_action: action });
    if (error) throw new Error(`consumeApiQuota: ${error.message}`);
    return data === true;
  }

  /** A late invalid replay must never overwrite a queued or completed attempt. */
  async updateSubmissionFailure(clipId: string, status: 'invalid' | 'error', failure: unknown): Promise<boolean> {
    if (!this.userId) throw new Error('updateSubmissionFailure requires an owner');
    const { data, error } = await this.client.from('video_clips')
      .update({ processing_status: status, processing_error: failure })
      .eq('id', clipId).eq('user_id', this.userId)
      .in('processing_status', ['pending', 'processing', 'tracking', 'invalid', 'error']).select('id');
    if (error) throw new Error(`updateSubmissionFailure: ${error.message}`);
    return Boolean(data?.length);
  }

  /** Returns the summary, not the row: the RPC returns the whole
   * `pose_extractions` row, and without the projection PostgREST echoed the
   * landmarks the phone had just uploaded straight back to `api/`. */
  async submitExtractionAndEnqueue(input: Parameters<SupabaseStore['createPoseExtraction']>[0]): Promise<PoseExtractionSummary> {
    if (!this.userId) throw new Error('submitExtractionAndEnqueue requires a user-scoped store');
    const { data, error } = await this.client
      .rpc('submit_extraction_and_enqueue', { owner_id: this.userId, payload: { ...input, landmarks: quantizeLandmarks(input.landmarks) } })
      .select(POSE_EXTRACTION_SUMMARY_COLUMNS);
    if (error) throw new Error(`submitExtractionAndEnqueue: ${error.message}`);
    // A function returning one composite row comes back as an object, not an
    // array, with or without the projection.
    return data as unknown as PoseExtractionSummary;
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
        user_id: this.userId ?? input.userId ?? null,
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
    if (this.userId) {
      const clip = await this.getVideoClipById(clipId);
      if (!clip || clip.user_id !== this.userId) throw new Error('Attempt not found');
    }
    const { error: dbError } = await this.client
      .from('video_clips')
      .update({ processing_status: status, processing_error: error ?? null })
      .eq('id', clipId);
    if (dbError) throw new Error(`updateProcessingStatus(${clipId}, ${status}): ${dbError.message}`);
  }

  /** Ends a `tracking` attempt as `error` (a timeout, a tracker failure, a
   * failed submission). The status filter lives in the UPDATE itself, so a
   * callback that already moved the attempt on to `analyzing` is never
   * overwritten. `startedAt` also pins the tracking run the caller observed.
   * `includeTimedOut` also replaces a recorded `tracking_timed_out` - and
   * only that - for a tracker failure that arrives after the poll gave up,
   * since the tracker's own reason is the more precise one. Returns whether
   * a row changed. */
  async failTracking(clipId: string, failure: unknown, guard: { startedAt?: string; includeTimedOut?: boolean } = {}): Promise<boolean> {
    let query = this.client.from('video_clips').update({ processing_status: 'error', processing_error: failure })
      .eq('id', clipId).eq('role', 'attempt');
    query = guard.includeTimedOut
      ? query.or('processing_status.eq.tracking,and(processing_status.eq.error,processing_error->>reason.eq.tracking_timed_out)')
      : query.eq('processing_status', 'tracking');
    if (this.userId) query = query.eq('user_id', this.userId);
    if (guard.startedAt) query = query.eq('tracking_started_at', guard.startedAt);
    const { data, error } = await query.select('id');
    if (error) throw new Error(`failTracking(${clipId}): ${error.message}`);
    return Boolean(data?.length);
  }

  /** Stores the GPU tracker's latest progress on an attempt it is tracking.
   * Only while `tracking`: a progress report that arrives after the job's
   * callback moved the attempt on changes nothing. Returns whether a row was
   * written. Service-role only (the tracker has no user session). */
  async recordTrackingProgress(clipId: string, progress: { stage: string; fraction: number }): Promise<boolean> {
    const trackingProgress: TrackingProgress = { ...progress, reportedAt: new Date().toISOString() };
    const { data, error } = await this.client.from('video_clips').update({ tracking_progress: trackingProgress })
      .eq('id', clipId).eq('role', 'attempt').eq('processing_status', 'tracking')
      .select('id');
    if (error) throw new Error(`recordTrackingProgress(${clipId}): ${error.message}`);
    return Boolean(data?.length);
  }

  /** Marks an attempt as being tracked on the GPU server. Only a `pending`
   * attempt may start, and so each attempt is tracked at most once:
   * - the tracker's callback carries no job id, so after a failure or a
   *   timeout a late callback from the first job could not be told apart
   *   from a retry's - a failed attempt is replaced by a new attempt instead;
   * - flipping an `analyzing`/`complete` clip back to `tracking` would defeat
   *   submit_extraction_and_enqueue's status-based idempotency, and a second
   *   submit would insert a duplicate extraction and evaluate job.
   * The filters live in the UPDATE itself so check and write are one statement. */
  async startTracking(clipId: string): Promise<void> {
    if (this.userId) {
      const clip = await this.getVideoClipById(clipId);
      if (!clip || clip.user_id !== this.userId) throw new Error('Attempt not found');
    }
    const { data, error } = await this.client
      .from('video_clips')
      .update({ processing_status: 'tracking', processing_error: null, tracking_started_at: new Date().toISOString() })
      .eq('id', clipId)
      .eq('role', 'attempt')
      .eq('processing_status', 'pending')
      .select('id');
    if (error) throw new Error(`startTracking(${clipId}): ${error.message}`);
    if (!data?.length) {
      throw new Error(`startTracking(${clipId}): no attempt in 'pending' status with that id (a failed attempt is never tracked again; start a new attempt)`);
    }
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
    if (this.userId) query = query.or(`role.eq.reference,user_id.eq.${this.userId}`);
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
    let query = this.client.from('video_clips').select('*').eq('id', id);
    if (this.userId) query = query.or(`role.eq.reference,user_id.eq.${this.userId}`);
    const { data, error } = await query.maybeSingle();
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
    /** Server-tracked rows only (migration 20261112120000); null otherwise. */
    tracksPath?: string;
    phaseSeekMs?: Record<string, number>;
    trackerVersion?: string;
    gpuSeconds?: number;
  }): Promise<PoseExtractionSummary> {
    if (this.userId) {
      const clip = await this.getVideoClipById(input.clipId);
      if (!clip || clip.user_id !== this.userId) throw new Error('Attempt not found');
    }
    // Quantized here as well as at every entry point: whatever a caller
    // passes, no row stores float noise (see pipeline/src/quantize.ts). And
    // the caller already holds the landmarks it is writing; returning them
    // would download the same megabytes it just uploaded.
    const landmarks = quantizeLandmarks(input.landmarks);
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
        landmarks,
        dtw_confidence: input.dtwConfidence ?? null,
        extraction_source: input.extractionSource ?? null,
        tracks_path: input.tracksPath ?? null,
        phase_seek_ms: input.phaseSeekMs ?? null,
        tracker_version: input.trackerVersion ?? null,
        gpu_seconds: input.gpuSeconds ?? null,
      })
      .select(POSE_EXTRACTION_SUMMARY_COLUMNS)
      .single();
    if (error) throw new Error(`createPoseExtraction: ${error.message}`);
    this.config.landmarksCache?.set((data as unknown as PoseExtractionSummary).id, landmarks);
    return data as unknown as PoseExtractionSummary;
  }

  /** Most recent extraction for one clip, WITHOUT `landmarks` - "current"
   * per the versioning design (see supabase/migrations/0001_schema.sql).
   *
   * Use this for anything that reads phases/metrics/side and does not draw a
   * skeleton, which is every read path in `api/`. See
   * POSE_EXTRACTION_SUMMARY_COLUMNS for what the full row costs. */
  async getLatestPoseExtractionSummary(clipId: string): Promise<PoseExtractionSummary | null> {
    if (this.userId && !(await this.getVideoClipById(clipId))) return null;
    const { data, error } = await this.client
      .from('pose_extractions')
      .select(POSE_EXTRACTION_SUMMARY_COLUMNS)
      .eq('clip_id', clipId)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw new Error(`getLatestPoseExtractionSummary: ${error.message}`);
    return data as PoseExtractionSummary | null;
  }

  /** The newest extraction for each of many clips, WITHOUT `landmarks`, in
   * ONE query - the batch form of `getLatestPoseExtractionSummary`, for the
   * history list, which otherwise issues one query per attempt.
   *
   * Dedupes client-side for the same reason
   * `getLatestPoseExtractionsForSkill` does: "distinct on (clip_id) order by
   * created_at desc" is not expressible through the PostgREST client. The
   * rows are ordered newest-first, so the first one seen per clip wins. Safe
   * to fetch every extraction rather than just the newest because this
   * projection excludes `landmarks` - a row here is ~0.6 KB, not 2.73 MB. */
  async getLatestPoseExtractionSummariesForClips(clipIds: string[]): Promise<Map<string, PoseExtractionSummary>> {
    if (this.userId) clipIds = [...(await this.getVideoClipsByIds(clipIds)).keys()];
    if (clipIds.length === 0) return new Map();
    const { data, error } = await this.client
      .from('pose_extractions')
      .select(POSE_EXTRACTION_SUMMARY_COLUMNS)
      .in('clip_id', clipIds)
      .order('created_at', { ascending: false });
    if (error) throw new Error(`getLatestPoseExtractionSummariesForClips: ${error.message}`);
    const byClip = new Map<string, PoseExtractionSummary>();
    for (const row of (data ?? []) as unknown as PoseExtractionSummary[]) {
      if (!byClip.has(row.clip_id)) byClip.set(row.clip_id, row);
    }
    return byClip;
  }

  /** Many clips in one query, keyed by id - the batch form of
   * `getVideoClipById`. */
  async getVideoClipsByIds(ids: string[]): Promise<Map<string, VideoClipRow>> {
    if (ids.length === 0) return new Map();
    let query = this.client.from('video_clips').select('*').in('id', ids);
    if (this.userId) query = query.or(`role.eq.reference,user_id.eq.${this.userId}`);
    const { data, error } = await query.order('created_at', { ascending: false });
    if (error) throw new Error(`getVideoClipsByIds: ${error.message}`);
    return new Map((data ?? []).map((row) => [row.id, row]));
  }

  /** One extraction by id, WITHOUT `landmarks` - same reasoning as
   * `getLatestPoseExtractionSummary`. */
  async getPoseExtractionSummaryById(id: string): Promise<PoseExtractionSummary | null> {
    const { data, error } = await this.client
      .from('pose_extractions')
      .select(POSE_EXTRACTION_SUMMARY_COLUMNS)
      .eq('id', id)
      .maybeSingle();
    if (error) throw new Error(`getPoseExtractionSummaryById: ${error.message}`);
    if (data && this.userId && !(await this.getVideoClipById(data.clip_id))) return null;
    return data as PoseExtractionSummary | null;
  }

  /** Most recent extraction for one clip, landmarks included. Only for
   * callers that actually need every frame - as of ADR 0018 no worker draws
   * an overlay from Storage any more (that moved on-device); the one
   * production-code caller left is devtools/review's synchronous
   * re-derivation. Everything else wants `getLatestPoseExtractionSummary`. */
  async getLatestPoseExtraction(clipId: string): Promise<PoseExtractionRow | null> {
    const summary = await this.getLatestPoseExtractionSummary(clipId);
    return summary ? (await this.withLandmarks([summary]))[0]! : null;
  }

  /** Attaches landmarks to summaries, downloading only the ones the injected
   * `landmarksCache` does not already hold, LANDMARK_FETCH_CHUNK rows per
   * query. Not one query for all of them: a row is 0.1-3 MB, and asking for
   * 14 tennis references at once (an empty cache on a fresh checkout) hit
   * "canceling statement due to statement timeout" - Postgres has to detoast
   * and serialize every row before any of it is sent. */
  private async withLandmarks(summaries: PoseExtractionSummary[]): Promise<PoseExtractionRow[]> {
    const cache = this.config.landmarksCache;
    const byId = new Map<string, FrameLandmarks[]>();
    const missing: string[] = [];
    for (const { id } of summaries) {
      const cached = cache?.get(id);
      if (cached) byId.set(id, cached);
      else missing.push(id);
    }
    for (let from = 0; from < missing.length; from += LANDMARK_FETCH_CHUNK) {
      const chunk = missing.slice(from, from + LANDMARK_FETCH_CHUNK);
      const { data, error } = await this.client.from('pose_extractions').select('id, landmarks').in('id', chunk);
      if (error) throw new Error(`withLandmarks(${chunk.length} of ${missing.length} extractions): ${error.message}`);
      for (const row of (data ?? []) as Array<{ id: string; landmarks: FrameLandmarks[] }>) {
        byId.set(row.id, row.landmarks);
        cache?.set(row.id, row.landmarks);
      }
    }
    return summaries.map((summary) => {
      const landmarks = byId.get(summary.id);
      if (!landmarks) throw new Error(`withLandmarks: extraction ${summary.id} disappeared between reads`);
      return { ...summary, landmarks };
    });
  }

  /** Just the image-space landmarks at specific frames, sliced server-side
   * with a PostgREST JSON path, keyed by the caller's own label (a phase
   * name). Measured on basketball's reference extraction: 11 KB for four
   * key frames versus 721 KB for the full row. A frame with no detection
   * comes back `null`. */
  async getImageLandmarksAtFrames(extractionId: string, frames: Record<string, number>): Promise<Record<string, Landmark[] | null>> {
    const labels = Object.keys(frames);
    if (labels.length === 0) return {};
    for (const label of labels) {
      if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(label) || !Number.isInteger(frames[label]) || frames[label]! < 0) {
        throw new Error(`getImageLandmarksAtFrames: invalid frame "${label}"=${frames[label]}`);
      }
    }
    const select = labels.map((label) => `${label}:landmarks->${frames[label]}->image`).join(',');
    const { data, error } = await this.client.from('pose_extractions').select(select).eq('id', extractionId).maybeSingle();
    if (error) throw new Error(`getImageLandmarksAtFrames(${extractionId}): ${error.message}`);
    if (!data) throw new Error(`getImageLandmarksAtFrames: no extraction ${extractionId}`);
    return data as unknown as Record<string, Landmark[] | null>;
  }

  /**
   * The last frame's `timestampMs` for each extraction, sliced server-side
   * with a PostgREST JSON path (`->-1` is the array's last element), keyed
   * by extraction id. Frame timestamps start at 0, so this is the clip's
   * length to within one frame - what `track-references` needs to preview a
   * GPU run's cost without downloading a single landmarks array (0.1-3 MB
   * per row, see POSE_EXTRACTION_SUMMARY_COLUMNS).
   *
   * Chunked like `withLandmarks`: the response is tiny, but Postgres still
   * detoasts each whole row to slice it. An extraction whose slice is not a
   * number (no frames) is left out rather than given an invented length.
   */
  async getExtractionLastTimestampsMs(extractionIds: string[]): Promise<Map<string, number>> {
    const lengths = new Map<string, number>();
    for (let from = 0; from < extractionIds.length; from += LANDMARK_FETCH_CHUNK) {
      const chunk = extractionIds.slice(from, from + LANDMARK_FETCH_CHUNK);
      const { data, error } = await this.client.from('pose_extractions').select('id, lastTimestampMs:landmarks->-1->timestampMs').in('id', chunk);
      if (error) throw new Error(`getExtractionLastTimestampsMs(${chunk.length} of ${extractionIds.length} extractions): ${error.message}`);
      // Through unknown: supabase-js's type-level select parser has no negative
      // JSON index, though the server's (PostgREST) select grammar does.
      for (const row of (data ?? []) as unknown as Array<{ id: string; lastTimestampMs: unknown }>) {
        if (typeof row.lastTimestampMs === 'number' && Number.isFinite(row.lastTimestampMs)) lengths.set(row.id, row.lastTimestampMs);
      }
    }
    return lengths;
  }

  /**
   * Rewrites ONE extraction's derived analysis in place, leaving `landmarks`
   * untouched. The only legitimate caller is a re-analysis of stored landmarks
   * after phase detection or feature extraction changed (see
   * `scripts/reanalyzeReferences.ts`).
   *
   * Landmarks are raw instrument output and never change; everything else on
   * the row is derived from them by code that does. When that code moves, a
   * stored row keeps numbers no current code would produce, and a tolerance
   * band built from it is calibrated to an instrument that no longer exists
   * (docs/ARCHITECTURE.md). Re-deriving is the fix, and it needs no device, no
   * simulator and no re-extraction.
   *
   * Deliberately an UPDATE rather than a new extraction row. A re-analysis
   * produces no new measurement — it is the same instrument reading, read
   * correctly — so versioning it would leave two rows where the newer one is
   * not newer evidence, and every "latest extraction" read would silently
   * change meaning. Attempts are never re-analysed at all: an old attempt
   * keeps the numbers the athlete was actually shown.
   */
  async updatePoseExtractionAnalysis(
    id: string,
    analysis: { keyFrames: Phases; features: ContractMetrics; shootingSide: Side; fps: number; canonicalYawDegrees: number; phaseSeekMs?: Record<string, number> },
  ): Promise<PoseExtractionSummary> {
    const { data, error } = await this.client
      .from('pose_extractions')
      .update({
        key_frames: analysis.keyFrames,
        features: analysis.features,
        shooting_side: analysis.shootingSide,
        fps: analysis.fps,
        canonical_yaw_degrees: analysis.canonicalYawDegrees,
        ...(analysis.phaseSeekMs !== undefined ? { phase_seek_ms: analysis.phaseSeekMs } : {}),
      })
      .eq('id', id)
      .select(POSE_EXTRACTION_SUMMARY_COLUMNS)
      .single();
    if (error) throw new Error(`updatePoseExtractionAnalysis(${id}): ${error.message}`);
    return data as unknown as PoseExtractionSummary;
  }

  /**
   * Rewrites ONE extraction's landmarks, for the single purpose of rounding
   * them to `LANDMARK_DECIMALS` (scripts/backfillQuantizedLandmarks.ts).
   *
   * Landmarks are otherwise immutable - that is what lets an extraction id be
   * a permanent cache key (`LandmarksCache`) and what makes a stored row
   * comparable with a re-derivation. Rounding is the one rewrite that
   * preserves the measurement: it drops digits MediaPipe never measured (it
   * computes in 32-bit floats), and it is proven not to move any phase, side
   * or validity verdict on real clips (pipeline/test/quantize.test.ts). The
   * backfill checks that again per row before writing, and refuses the row if
   * anything moved. Do not use this for anything else.
   */
  async quantizeStoredLandmarks(id: string, landmarks: FrameLandmarks[]): Promise<void> {
    const quantized = quantizeLandmarks(landmarks);
    const { error } = await this.client.from('pose_extractions').update({ landmarks: quantized }).eq('id', id).select('id').single();
    if (error) throw new Error(`quantizeStoredLandmarks(${id}): ${error.message}`);
    this.config.landmarksCache?.set(id, quantized);
  }

  async getPoseExtractionById(id: string): Promise<PoseExtractionRow | null> {
    const summary = await this.getPoseExtractionSummaryById(id);
    return summary ? (await this.withLandmarks([summary]))[0]! : null;
  }

  /** The current (most recent) extraction for every clip of a skill/role -
   * used to build a reference_bands row from every reference clip, or to
   * list a skill's attempt history. Dedupes client-side since a "distinct
   * on clip_id, newest first" query isn't expressible through the
   * supabase-js query builder. */
  async getLatestPoseExtractionsForSkill(skill: SkillId, role: ClipRole): Promise<Array<PoseExtractionRow & { clip: VideoClipRow }>> {
    const clips = await this.getVideoClips(skill, role);
    if (clips.length === 0) return [];
    // Summaries first, landmarks second: the old `select('*')` downloaded
    // every SUPERSEDED extraction's landmarks too, only to discard them in
    // the dedupe below.
    const { data, error } = await this.client
      .from('pose_extractions')
      .select(POSE_EXTRACTION_SUMMARY_COLUMNS)
      .in('clip_id', clips.map((c) => c.id))
      .order('created_at', { ascending: false });
    if (error) throw new Error(`getLatestPoseExtractionsForSkill: ${error.message}`);

    const clipById = new Map(clips.map((c) => [c.id, c]));
    const latestByClipId = new Map<string, PoseExtractionSummary>();
    for (const row of (data ?? []) as unknown as PoseExtractionSummary[]) {
      if (!latestByClipId.has(row.clip_id)) latestByClipId.set(row.clip_id, row);
    }
    const rows = await this.withLandmarks([...latestByClipId.values()]);
    return rows.map((row) => ({ ...row, clip: clipById.get(row.clip_id)! }));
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
    const { data, error } = await this.client.from('attempt_evaluations').insert({
      pose_extraction_id: input.poseExtractionId, reference_band_id: input.referenceBandId,
      previous_evaluation_id: input.previousEvaluationId ?? null, diffs: input.diffs,
      coach_output: input.coachOutput, feedback_text: input.feedbackText,
    }).select().single();
    if (error) throw new Error(`createAttemptEvaluation: ${error.message}`);
    return data;
  }

  /** Hosted worker completion is repeat-safe and changes status atomically. */
  async completeAttemptEvaluation(input: Parameters<SupabaseStore['createAttemptEvaluation']>[0]): Promise<AttemptEvaluationRow> {
    const { data, error } = await this.client.rpc('complete_attempt_evaluation', { payload: input });
    if (error) throw new Error(`completeAttemptEvaluation: ${error.message}`);
    return data;
  }

  /**
   * Most recent attempt_evaluations row for a skill, joined through
   * pose_extractions -> video_clips to filter by skill and
   * role = 'attempt' - used both for the progress-note memory beat and to
   * populate a new evaluation's `previous_evaluation_id`.
   */
  async getLatestAttemptEvaluationForSkill(skill: SkillId, userId: string | null | undefined = this.userId): Promise<AttemptEvaluationRow | null> {
    let query = this.client
      .from('attempt_evaluations')
      .select('*, pose_extractions!inner(clip_id, video_clips!inner(skill, role, user_id))')
      .eq('pose_extractions.video_clips.skill', skill)
      .eq('pose_extractions.video_clips.role', 'attempt');
    const owner = userId;
    if (owner !== undefined) query = owner === null ? query.is('pose_extractions.video_clips.user_id', null) : query.eq('pose_extractions.video_clips.user_id', owner);
    const { data, error } = await query
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw new Error(`getLatestAttemptEvaluationForSkill: ${error.message}`);
    return data;
  }

  async getAttemptEvaluationById(id: string): Promise<AttemptEvaluationRow | null> {
    const { data, error } = await this.client.from('attempt_evaluations').select('*').eq('id', id).maybeSingle();
    if (error) throw new Error(`getAttemptEvaluationById: ${error.message}`);
    if (data && this.userId && !(await this.getPoseExtractionSummaryById(data.pose_extraction_id))) return null;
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
    if (data && this.userId && !(await this.getPoseExtractionSummaryById(data.pose_extraction_id))) return null;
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
  async listAttemptEvaluationsForSkill(skill: SkillId, limit = 50): Promise<AttemptEvaluationWithClip[]> {
    let query = this.client
      .from('attempt_evaluations')
      .select('*, pose_extractions!inner(clip_id, video_clips!inner(skill, role, user_id))')
      .eq('pose_extractions.video_clips.skill', skill)
      .eq('pose_extractions.video_clips.role', 'attempt');
    const owner = this.userId;
    if (owner !== undefined) query = owner === null ? query.is('pose_extractions.video_clips.user_id', null) : query.eq('pose_extractions.video_clips.user_id', owner);
    const { data, error } = await query
      .order('created_at', { ascending: false })
      .limit(Math.max(limit * 4, 200));
    if (error) throw new Error(`listAttemptEvaluationsForSkill: ${error.message}`);

    const seenClips = new Set<string>();
    const deduped: AttemptEvaluationWithClip[] = [];
    for (const row of data ?? []) {
      const clipId = (row as unknown as { pose_extractions: { clip_id: string } }).pose_extractions.clip_id;
      if (seenClips.has(clipId)) continue;
      seenClips.add(clipId);
      // Surfaced rather than left buried in the embedded join: the caller
      // needs the clip, and re-deriving it cost one
      // getPoseExtractionSummaryById per row - 21 queries for data the join
      // above already returned.
      deduped.push({ ...(row as AttemptEvaluationRow), clipId });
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

  /** `metadata` lands in `storage.objects.user_metadata` - a rendered still
   * records the frame it was drawn from, so a still left behind by a later
   * re-analysis can be detected (scripts/storageInventory.ts). */
  async uploadObject(bucket: string, path: string, body: Blob | ArrayBuffer | Buffer, contentType: string, metadata?: Record<string, string>): Promise<void> {
    const { error } = await this.client.storage.from(bucket).upload(path, body, { contentType, upsert: true, ...(metadata && { metadata }) });
    if (error) throw new Error(`uploadObject(${bucket}/${path}): ${error.message}`);
  }

  /** For the phone-uploads-directly-to-Storage step in docs/design/README.md's
   * system diagram - api/ mints this with the service key, the app PUTs the
   * bytes straight to the returned URL, the service key itself never reaches
   * the client. The returned URL already carries its one-time token; no
   * separate auth step needed on the PUT.
   *
   * `upsert` is required for issue #44's two-pass on-device rendering: pass 2
   * re-draws the SAME rendered-frames object pass 1 wrote, and Storage
   * rejects an upload over an existing object without it. Off by default, so
   * a path that is only ever written once still fails loudly if something
   * writes it twice. */
  async createSignedUploadUrl(bucket: string, path: string, options?: { upsert: boolean }): Promise<string> {
    const { data, error } = await this.client.storage.from(bucket).createSignedUploadUrl(path, options);
    if (error) throw new Error(`createSignedUploadUrl(${bucket}/${path}): ${error.message}`);
    return data.signedUrl;
  }

  async downloadObject(bucket: string, path: string): Promise<ArrayBuffer> {
    const { data, error } = await this.client.storage.from(bucket).download(path);
    if (error) throw new Error(`downloadObject(${bucket}/${path}): ${error.message}`);
    return data.arrayBuffer();
  }

  /** Reads a ClipTracks object the GPU tracker wrote. It uploads gzip with
   * Content-Type application/gzip and no Content-Encoding, so the bytes come
   * back compressed; sniff the magic bytes rather than trust the name. Uses
   * the Web DecompressionStream, never node:zlib, because this package is
   * also bundled into the Deno Edge Function. Returns unknown: the caller
   * validates it against the ClipTracks contract in pipeline/src/tracks.ts. */
  async downloadTracks(path: string): Promise<unknown> {
    const bytes = new Uint8Array(await this.downloadObject(TRACKS_BUCKET, path));
    const isGzip = bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
    try {
      let text: string;
      if (isGzip && typeof DecompressionStream !== 'undefined') {
        const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
        text = await new Response(stream).text();
      } else {
        text = new TextDecoder().decode(bytes);
      }
      return JSON.parse(text);
    } catch (error) {
      throw new Error(`downloadTracks(${TRACKS_BUCKET}/${path}): ${error instanceof Error ? error.message : String(error)}`);
    }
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

  /** Removes many objects, 100 per Storage request. Returns how many Storage
   * reported removed. Deciding WHAT is safe to remove is the caller's job -
   * see scripts/storageInventory.ts. */
  async deleteObjects(bucket: string, paths: string[]): Promise<number> {
    let removed = 0;
    for (let i = 0; i < paths.length; i += 100) {
      const { data, error } = await this.client.storage.from(bucket).remove(paths.slice(i, i + 100));
      if (error) throw new Error(`deleteObjects(${bucket}, ${paths.length} paths): ${error.message}`);
      removed += data?.length ?? 0;
    }
    return removed;
  }

  /**
   * Signs many objects in ONE request, keyed by path, with `null` for any
   * path that could not be signed.
   *
   * The singular form below is a round trip per object, and the attempt
   * history needs five per attempt (one video, four stills) - 110 calls for
   * 21 attempts, which dominated that endpoint's ~4s.
   *
   * A `null` is a normal outcome, not an error: an undetected key frame has
   * no still, and the plural API reports that per item rather than failing
   * the whole call (verified against real storage). That is what preserves
   * the app's "Not detected" panel instead of turning it into a 500.
   */
  async createSignedUrls(bucket: string, paths: string[], ttlSeconds: number): Promise<Map<string, string | null>> {
    if (paths.length === 0) return new Map();
    const { data, error } = await this.client.storage.from(bucket).createSignedUrls(paths, ttlSeconds);
    if (error) throw new Error(`createSignedUrls(${bucket}, ${paths.length} paths): ${error.message}`);
    return new Map((data ?? []).map((item) => [item.path ?? '', item.error ? null : item.signedUrl]));
  }

  /**
   * When each object was last written, keyed by path; a missing object is
   * simply absent. Signed URLs carry a fresh token on every signing, so
   * clients cannot cache by URL - this is the stable half of a cache key
   * (path + last write), and it still changes when an object is rewritten in
   * place, which the attempt stills are (base skeleton, then flaw callout).
   *
   * Reads `storage.objects` through `public.storage_object_versions`
   * (migration 20260914120000).
   */
  async getStorageObjectVersions(bucket: string, paths: string[]): Promise<Map<string, string>> {
    if (paths.length === 0) return new Map();
    const { data, error } = await this.client.rpc('storage_object_versions', { bucket, paths });
    if (error) throw new Error(`getStorageObjectVersions(${bucket}, ${paths.length} paths): ${error.message}`);
    return new Map(((data ?? []) as Array<{ name: string; version: string }>).map((row) => [row.name, row.version]));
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

  /**
   * Permanently deletes every attempt this user owns - `video_clips` rows
   * (which cascade to `pose_extractions` and `attempt_evaluations`, see
   * `supabase/migrations/0001_schema.sql`'s `on delete cascade`) plus every
   * `rendered-frames` still those extractions produced, each attempt's
   * `tracks` object, and any uploaded attempt video still in `video-clips`.
   * Backs the delete-my-data request path - see docs/PRIVACY.md.
   *
   * The clip query filters on `user_id` AND `role = 'attempt'`, so a
   * reference clip can never be named: no reference row has ever had a
   * user_id (see docs/ARCHITECTURE.md's data model), and the role filter
   * keeps that true even if one ever did.
   *
   * Storage cleanup is best-effort and runs BEFORE the row delete on
   * purpose: a stray orphaned still is harmless (unreachable the instant its
   * extraction row is gone, since `rendered-frames`' own read policy scopes
   * on the extraction id - see paths.ts), but a storage failure must never
   * block the row deletion an account-deletion request actually depends on.
   *
   * Takes no id argument on purpose, unlike `consumeApiQuota` - this always
   * acts on `this.userId` (validated as a real UUID at construction, see the
   * constructor's own check), the same per-request-owner binding
   * `createVideoClip`/`updateSubmissionFailure` already trust, so a caller
   * can never pass the wrong id and delete someone else's data by mistake.
   */
  async deleteAllDataForUser(): Promise<{ clipsDeleted: number }> {
    if (!this.userId) throw new Error('deleteAllDataForUser requires an owner');
    const { data: clips, error: clipsError } = await this.client
      .from('video_clips')
      .select('id, skill, storage_path')
      .eq('user_id', this.userId)
      // Belt and braces: a reference row can never be named here, even if one
      // ever carries a user_id.
      .eq('role', 'attempt');
    if (clipsError) throw new Error(`deleteAllDataForUser: list clips: ${clipsError.message}`);
    if (!clips || clips.length === 0) return { clipsDeleted: 0 };

    const clipIds = clips.map((c: { id: string }) => c.id);
    const skillByClip = new Map(clips.map((c: { id: string; skill: SkillId }) => [c.id, c.skill]));

    const { data: extractions, error: extractionsError } = await this.client
      .from('pose_extractions')
      .select('id, clip_id, key_frames')
      .in('clip_id', clipIds);
    if (extractionsError) throw new Error(`deleteAllDataForUser: list extractions: ${extractionsError.message}`);

    const stillPaths: string[] = [];
    for (const ext of (extractions ?? []) as { id: string; clip_id: string; key_frames: Phases | null }[]) {
      const skill = skillByClip.get(ext.clip_id);
      if (!skill || !ext.key_frames) continue;
      for (const phase of Object.keys(ext.key_frames)) {
        stillPaths.push(renderedFramePath(skill, ext.id, phase as Phase), cleanFramePath(skill, ext.id, phase));
      }
    }
    // Server tracking (R32): each attempt also owns a tracks object and, until
    // tracking finishes or it is pruned, its uploaded video. Removing an object
    // that does not exist is not an error in Storage, so no existence check.
    const clipRows = clips as { id: string; skill: SkillId; storage_path: string | null }[];
    await this.removeObjectsBestEffort(RENDERED_FRAMES_BUCKET, stillPaths);
    await this.removeObjectsBestEffort(TRACKS_BUCKET, clipRows.map((c) => tracksPath(c.skill, c.id)));
    await this.removeObjectsBestEffort(VIDEO_CLIPS_BUCKET, clipRows.flatMap((c) => (c.storage_path ? [c.storage_path] : [])));

    const { error: deleteError } = await this.client.from('video_clips').delete().eq('user_id', this.userId).eq('role', 'attempt');
    if (deleteError) throw new Error(`deleteAllDataForUser: delete clips: ${deleteError.message}`);
    return { clipsDeleted: clips.length };
  }

  /** Logged, not thrown: the rows deleted after this are the part of a
   * delete-my-data request that must succeed. A leftover object is
   * unreachable once its row is gone. */
  private async removeObjectsBestEffort(bucket: string, paths: string[]): Promise<void> {
    if (paths.length === 0) return;
    const { error } = await this.client.storage.from(bucket).remove(paths);
    if (error) console.error(`deleteAllDataForUser: ${bucket} cleanup failed for user ${this.userId}: ${error.message}`);
  }
}
