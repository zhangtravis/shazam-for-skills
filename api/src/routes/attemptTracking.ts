import type { FastifyInstance, FastifyReply } from 'fastify';
import { parseClipTracks, TracksFormatError, type Landmark } from 'pipeline';
import { loadSkill } from 'skill-registry';
import {
  tracksPath, TRACKS_BUCKET, VIDEO_CLIPS_BUCKET,
  type SupabaseStore, type QueueStore, type VideoClipRow,
} from 'supabase-client';
import { analyzeAndPersistAttempt, ReferenceBandMissingError } from '../attemptSubmission.js';
import {
  createTrackerClient, requireCallbackSecret, requireTrackerConfig, secretMatches, trackerCallbackUrl,
  TrackerNotConfiguredError, TRACKER_CALLBACK_PATH, TRACKER_SECRET_HEADER,
  type TrackerClient, type TrackerConfig,
} from '../trackerClient.js';

/**
 * Server tracking (ADR 0022): the phone uploads the whole video, the GPU
 * tracker turns it into a ClipTracks object, and its callback runs the same
 * analysis `submit-extraction` runs on phone landmarks.
 *
 * Every attempt is tracked at most once (ruling R20): the callback carries no
 * job id, so a late callback from a first job could not be told apart from a
 * retry's. A failed or timed-out attempt stays failed and the app starts a
 * new attempt; only a late SUCCESS for a timed-out attempt is accepted.
 */

/** A job Modal kills at its 900 s limit sends no callback; past this, the
 * attempt is reported as failed rather than tracking forever. */
export const TRACKING_TIMEOUT_MS = 10 * 60_000;
/** The tracker downloads the video within its job, which Modal caps at 900 s. */
const VIDEO_URL_TTL_SECONDS = 3600;
const TRACKING_REQUIRES_HOSTED = 'Server tracking requires owner-scoped hosted mode with atomic persistence';
/** What the attempt and the app are told. The raw error goes to the logs only:
 * Deno's fetch errors quote the tracker URL they were sending to. */
const SUBMIT_FAILED_MESSAGE = 'the tracker did not accept the job';

export type TrackingFailureReason = 'tracking_failed' | 'tracking_timed_out' | 'tracking_submit_failed';
/** `video_clips.processing_error` for a tracking failure. */
export interface TrackingFailure { reason: TrackingFailureReason; message: string }

const failure = (reason: TrackingFailureReason, message: string): TrackingFailure => ({ reason, message });

function failureReason(error: unknown): string | undefined {
  return error && typeof error === 'object' && 'reason' in error && typeof error.reason === 'string' ? error.reason : undefined;
}

/** Statuses `submit-video` reports as they are and never acts on. */
const NOT_STARTABLE = new Set(['tracking', 'analyzing', 'complete', 'invalid', 'error']);

export interface TrackingOptions {
  hosted?: boolean;
  /** Injected in tests; otherwise an HTTP client for the configured submit URL. */
  tracker?: TrackerClient;
  trackerConfig?: Partial<TrackerConfig>;
  /** Only the callback server has these: the tracker has no user session, so
   * its callback reads with the service role and writes as the attempt's
   * owner (the submit RPC requires owner_id = the clip's user_id). */
  callbackStore?: SupabaseStore;
  createOwnerStore?: (userId: string) => SupabaseStore;
}

interface TrackerCallback {
  clipId: string;
  status: 'ok' | 'error';
  trackerVersion: string;
  gpuSeconds: number;
  /** Seconds per stage (download, decode, body, load, objects, upload), for logs. */
  stageSeconds?: unknown;
  error?: string;
}

/** Sent on the callback URL while the job runs, about once a second.
 * Best-effort on both sides: the tracker ignores a refusal, and a report
 * for an attempt that is no longer `tracking` changes nothing. */
interface TrackerProgress {
  clipId: string;
  status: 'progress';
  stage: string;
  fraction: number;
}

const PROGRESS_STAGE_PATTERN = /^[a-z]{1,32}$/;

/**
 * Persists the timeout for a `tracking` attempt older than TRACKING_TIMEOUT_MS
 * and updates `clip` to match. There is no scheduler, so whoever reads the
 * attempt applies it. The write is guarded by the run this read observed, so
 * a callback that completed the attempt in between is never overwritten.
 */
export async function applyTrackingTimeout(store: SupabaseStore, clip: VideoClipRow): Promise<void> {
  if (clip.processing_status !== 'tracking' || !clip.tracking_started_at
      || Date.now() - Date.parse(clip.tracking_started_at) <= TRACKING_TIMEOUT_MS) return;
  const timedOut = failure('tracking_timed_out', `tracking did not finish within ${TRACKING_TIMEOUT_MS / 60_000} minutes`);
  if (await store.failTracking(clip.id, timedOut, { startedAt: clip.tracking_started_at })) {
    clip.processing_status = 'error';
    clip.processing_error = timedOut;
  }
}

async function submitVideo(store: SupabaseStore, clip: VideoClipRow, options: TrackingOptions, reply: FastifyReply) {
  await applyTrackingTimeout(store, clip);
  const status = clip.processing_status ?? '';
  if (NOT_STARTABLE.has(status)) return { status };
  if (status !== 'pending') return reply.code(409).send({ error: `attempt is ${status || 'not an attempt'}; it cannot start tracking` });

  let config: TrackerConfig;
  try {
    config = requireTrackerConfig(options.trackerConfig);
  } catch (error) {
    if (error instanceof TrackerNotConfiguredError) return reply.code(503).send({ error: error.message });
    throw error;
  }

  // Checked explicitly so a missing upload is a 409 the app can act on (upload
  // again), not a signing failure indistinguishable from a Storage outage.
  const uploaded = await store.getStorageObjectVersions(VIDEO_CLIPS_BUCKET, [clip.storage_path]);
  if (!uploaded.has(clip.storage_path)) {
    return reply.code(409).send({ error: 'the attempt video has not been uploaded; request a video-upload-url and upload it first' });
  }
  // Both URLs before the status flips, so a signing failure leaves the
  // attempt pending rather than tracking with no job behind it.
  const videoUrl = await store.createSignedUrl(VIDEO_CLIPS_BUCKET, clip.storage_path, VIDEO_URL_TTL_SECONDS);
  // No upsert: each attempt is tracked once, so a second write is a bug and fails.
  const tracksUploadUrl = await store.createSignedUploadUrl(TRACKS_BUCKET, tracksPath(clip.skill, clip.id));
  // Also before the status flips: a registry error here must leave the
  // attempt pending, not use up its one tracking run.
  const objects = loadSkill(clip.skill).tracking?.objects ?? [];

  try {
    await store.startTracking(clip.id);
  } catch (error) {
    // A concurrent submit won the race: report what it started, send nothing.
    const current = await store.getVideoClipById(clip.id);
    if (current && NOT_STARTABLE.has(current.processing_status ?? '')) return { status: current.processing_status };
    throw error;
  }

  try {
    await (options.tracker ?? createTrackerClient(config)).submit({
      clipId: clip.id,
      videoUrl,
      tracksUploadUrl,
      objects,
      callbackUrl: trackerCallbackUrl(config.publicUrl),
    });
  } catch (error) {
    console.error(`submit-video: tracker submission failed for attempt ${clip.id}`, error);
    if (!await store.failTracking(clip.id, failure('tracking_submit_failed', SUBMIT_FAILED_MESSAGE))) {
      // The job ran anyway and its callback already moved the attempt on (a
      // lost reply, not a refused job): report that, not "start over".
      const current = await store.getVideoClipById(clip.id);
      if (current) return { status: current.processing_status };
    }
    return reply.code(502).send({ error: `${SUBMIT_FAILED_MESSAGE}; start a new attempt` });
  }
  return { status: 'tracking' };
}

function isProgressEvent(body: unknown): boolean {
  return Boolean(body) && typeof body === 'object' && (body as Record<string, unknown>).status === 'progress';
}

function validProgress(body: unknown): body is TrackerProgress {
  const b = body as Record<string, unknown>;
  return typeof b.clipId === 'string' && b.clipId !== ''
    && typeof b.stage === 'string' && PROGRESS_STAGE_PATTERN.test(b.stage)
    && typeof b.fraction === 'number' && Number.isFinite(b.fraction) && b.fraction >= 0 && b.fraction <= 1;
}

function validCallback(body: unknown): body is TrackerCallback {
  if (!body || typeof body !== 'object') return false;
  const b = body as Record<string, unknown>;
  return typeof b.clipId === 'string' && b.clipId !== ''
    && (b.status === 'ok' || b.status === 'error')
    && typeof b.trackerVersion === 'string'
    && typeof b.gpuSeconds === 'number' && Number.isFinite(b.gpuSeconds) && b.gpuSeconds >= 0
    && (b.error === undefined || typeof b.error === 'string');
}

/** The video's only use is being tracked, once (R20), so it goes as soon as
 * the attempt's outcome is stored. A failed delete must not undo a stored
 * attempt: it is logged, and `npm run prune-storage` sweeps what is left. */
async function deleteVideo(store: SupabaseStore, clip: VideoClipRow): Promise<void> {
  try {
    await store.deleteObject(VIDEO_CLIPS_BUCKET, clip.storage_path);
  } catch (error) {
    console.error(`tracker callback: could not delete video ${VIDEO_CLIPS_BUCKET}/${clip.storage_path} for attempt ${clip.id}; prune-storage will sweep it`, error);
  }
}

async function processCallback(body: TrackerCallback, options: TrackingOptions, queue: QueueStore, reply: FastifyReply) {
  const service = options.callbackStore;
  if (!service) throw new Error('Tracker callback service store missing');
  const clip = await service.getVideoClipById(body.clipId);
  if (!clip || clip.role !== 'attempt') return reply.code(404).send({ error: 'no such attempt' });

  const status = clip.processing_status ?? '';
  const timedOut = status === 'error' && failureReason(clip.processing_error) === 'tracking_timed_out';
  // A repeat of a callback already handled: answer as before, change nothing.
  if (['analyzing', 'complete', 'invalid'].includes(status)) return reply.code(204).send();
  if (status === 'error' && !timedOut) {
    console.warn(`tracker callback: attempt ${clip.id} already failed (${failureReason(clip.processing_error) ?? 'error'}); ignoring a "${body.status}" callback`);
    return reply.code(204).send();
  }
  if (status !== 'tracking' && !timedOut) return reply.code(409).send({ error: `attempt is ${status || 'not tracked'}, not tracking` });

  if (body.status === 'error') {
    const message = body.error || 'the tracker reported an error';
    console.warn(`tracker callback: tracking failed for attempt ${clip.id}: ${message}`);
    // includeTimedOut: the tracker's own reason replaces a timeout recorded while waiting.
    await service.failTracking(clip.id, failure('tracking_failed', message), { includeTimedOut: true });
    await deleteVideo(service, clip);
    return reply.code(204).send();
  }

  const owner = clip.user_id && options.createOwnerStore?.(clip.user_id);
  if (!owner) throw new Error(`Tracker callback: no owner store for attempt ${clip.id}`);
  const path = tracksPath(clip.skill, clip.id);
  // A failed download throws (500): the tracker retries, and the timeout
  // still covers a tracks object that never becomes readable.
  const raw = await service.downloadTracks(path);
  let tracks;
  try {
    tracks = parseClipTracks(raw);
  } catch (error) {
    if (!(error instanceof TracksFormatError)) throw error;
    // Not transient: a retry would read the same bytes.
    console.error(`tracker callback: tracks for attempt ${clip.id} break the ClipTracks contract`, error);
    await service.failTracking(clip.id, failure('tracking_failed', `the tracks file is invalid: ${error.message}`), { includeTimedOut: true });
    await deleteVideo(service, clip);
    return reply.code(422).send({ error: `tracks do not match the ClipTracks contract: ${error.message}` });
  }

  console.info(`tracker callback: attempt ${clip.id} tracked in ${body.gpuSeconds}s; stages ${JSON.stringify(body.stageSeconds ?? null)}`);
  if (body.trackerVersion !== tracks.trackerVersion) {
    console.warn(`tracker callback: attempt ${clip.id} reports tracker ${body.trackerVersion} but its tracks file says ${tracks.trackerVersion}; storing the file's`);
  }
  try {
    await analyzeAndPersistAttempt({
      store: owner, queue, clip, skill: clip.skill, tracks,
      extractionSource: 'gpu_server', tracksPath: path, hosted: true,
      // The tracks file's own version describes the data that was analyzed.
      trackerVersion: tracks.trackerVersion, gpuSeconds: body.gpuSeconds,
    });
  } catch (error) {
    if (!(error instanceof ReferenceBandMissingError)) throw error;
    // Already recorded on the attempt as `error`; a retried callback cannot fix it.
    console.error(`tracker callback: attempt ${clip.id} cannot be analyzed`, error);
  }
  await deleteVideo(service, clip);
  return reply.code(204).send();
}

export function registerAttemptTrackingRoutes(
  app: FastifyInstance, store: SupabaseStore, queue: QueueStore, options: TrackingOptions,
): void {
  // Not metered (edgeHandler.ts): the attempt it signs for was metered when
  // created, and the upsert keeps its Storage footprint at one object.
  app.post<{ Params: { id: string } }>('/v1/attempts/:id/video-upload-url', async (req, reply) => {
    const clip = await store.getVideoClipById(req.params.id);
    if (!clip || clip.role !== 'attempt') return reply.code(404).send({ error: 'no such attempt' });
    if (clip.processing_status !== 'pending') {
      return reply.code(409).send({ error: 'video upload is closed for this attempt' });
    }
    // upsert: a retried upload on a flaky connection overwrites the same object.
    return { uploadUrl: await store.createSignedUploadUrl(VIDEO_CLIPS_BUCKET, clip.storage_path, { upsert: true }) };
  });

  app.post<{ Params: { id: string }; Body: { skill?: unknown } }>('/v1/attempts/:id/submit-video', async (req, reply) => {
    // The local server has no owner on its attempts, so it cannot use the
    // owner-scoped RPC that makes the callback idempotent.
    if (!options.hosted) return reply.code(503).send({ error: TRACKING_REQUIRES_HOSTED });
    const clip = await store.getVideoClipById(req.params.id);
    if (!clip || clip.role !== 'attempt') return reply.code(404).send({ error: 'no such attempt' });
    if (req.body?.skill !== clip.skill) return reply.code(400).send({ error: 'skill does not match attempt' });
    return submitVideo(store, clip, options, reply);
  });

  // Only the callback server (the one given `callbackStore`) has this route:
  // a user-session server never exposes it at all. The secret is still
  // checked here as well as in edgeHandler.ts.
  if (options.callbackStore) app.post(TRACKER_CALLBACK_PATH, async (req, reply) => {
    let secret: string;
    try {
      secret = requireCallbackSecret(options.trackerConfig);
    } catch (error) {
      if (error instanceof TrackerNotConfiguredError) return reply.code(503).send({ error: error.message });
      throw error;
    }
    const given = req.headers[TRACKER_SECRET_HEADER];
    if (!await secretMatches(typeof given === 'string' ? given : undefined, secret)) {
      return reply.code(401).send({ error: 'invalid tracker secret' });
    }
    if (!options.hosted) return reply.code(503).send({ error: TRACKING_REQUIRES_HOSTED });
    if (isProgressEvent(req.body)) {
      if (!validProgress(req.body)) return reply.code(400).send({ error: 'invalid tracker progress' });
      const { clipId, stage, fraction } = req.body;
      const recorded = await options.callbackStore!.recordTrackingProgress(clipId, { stage, fraction });
      // 200, never 204: edgeHandler.ts wakes the coach worker on a 204, which
      // would otherwise happen once a second for every attempt being tracked.
      return reply.code(200).send({ recorded });
    }
    if (!validCallback(req.body)) return reply.code(400).send({ error: 'invalid tracker callback' });
    return processCallback(req.body, options, queue, reply);
  });

  // Keep this route last in the file: supabase-client/test/egressGuards.test.ts
  // reads from its path string to the end of the file.
  //
  // What the phone needs to grab and draw each phase's still from its own
  // copy of the video: the seek time stored at analysis, and that frame's
  // image landmarks - sliced server-side, never the whole landmarks column.
  app.get<{ Params: { id: string } }>('/v1/attempts/:id/phase-frames', async (req, reply) => {
    const clip = await store.getVideoClipById(req.params.id);
    if (!clip || clip.role !== 'attempt') return reply.code(404).send({ error: 'no such attempt' });
    const summary = await store.getLatestPoseExtractionSummary(clip.id);
    if (!summary) return reply.code(404).send({ error: 'no extraction for this attempt yet' });
    // Never defaulted: a guessed side would mirror every joint the app draws.
    if (!summary.shooting_side) return reply.code(404).send({ error: 'attempt extraction has no side recorded' });
    const seekMs = summary.phase_seek_ms;
    if (!seekMs) return reply.code(404).send({ error: 'attempt extraction predates stored seek times' });

    const images = await store.getImageLandmarksAtFrames(summary.id, summary.key_frames);
    const phases: Record<string, { frameIdx: number; seekMs: number; image: Landmark[] | null }> = {};
    for (const [phase, frameIdx] of Object.entries(summary.key_frames)) {
      if (seekMs[phase] === undefined) throw new Error(`phase-frames: extraction ${summary.id} has no seek time for phase "${phase}"`);
      // A key frame with no body detected still has a picture to grab at
      // seekMs; it just has no skeleton to draw, so `image` is null.
      phases[phase] = { frameIdx, seekMs: seekMs[phase], image: images[phase] ?? null };
    }
    return { side: summary.shooting_side, phases };
  });
}
