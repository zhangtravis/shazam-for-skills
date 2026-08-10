import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { SupabaseStore, QueueStore, ATTEMPT_STILLS_BUCKET, videoClipPath, attemptStillPath, type AttemptEvaluationRow, type VideoClipRow } from 'supabase-client';
import { analyzeAttempt, type FrameLandmarks, type LateralityConfig, type Phase } from 'pipeline';
import { stillUrlsFor, videoUrlFor } from '../media.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));

const EVALUATE_JOBS_QUEUE = 'evaluate_jobs';
const RENDER_STILLS_JOBS_QUEUE = 'render_stills_jobs';
const PHASES: Phase[] = ['setup', 'dip', 'release', 'followThrough'];

/** One signed upload URL per phase, so the app can PUT its on-device-
 * extracted stills straight to Storage the same way it already PUTs a video
 * - see app/lib/upload.ts. Bucket is ensured here rather than assumed to
 * exist, since attempt-stills (ADR 0015) is newer than video-clips. */
async function mintStillUploadUrls(store: SupabaseStore, skill: string, clipId: string): Promise<Record<Phase, string>> {
  await store.ensureBucket(ATTEMPT_STILLS_BUCKET);
  const entries = await Promise.all(
    PHASES.map(async (phase) => [phase, await store.createSignedUploadUrl(ATTEMPT_STILLS_BUCKET, attemptStillPath(skill, clipId, phase))] as const),
  );
  return Object.fromEntries(entries) as Record<Phase, string>;
}

// See docs/decisions/0015-on-device-ios-extraction.md. content/skills.json is
// a single object today (one skill), not a list - same map-cached-by-first-
// read pattern workers/src/mocapWorker.ts already uses, so the day a second
// skill's file is added, only this function's read needs to change.
const skillsPath = path.join(HERE, '..', '..', '..', 'content', 'skills.json');
const lateralityConfigs = new Map<string, LateralityConfig>();
function lateralityConfigFor(skill: string): LateralityConfig {
  if (!lateralityConfigs.has(skill)) {
    const all = JSON.parse(fs.readFileSync(skillsPath, 'utf8')) as { id: string; laterality: LateralityConfig };
    lateralityConfigs.set(all.id, all.laterality);
  }
  const config = lateralityConfigs.get(skill);
  if (!config) throw new Error(`no laterality config for skill "${skill}"`);
  return config;
}

interface AttemptView {
  attemptId: string;
  skill: string;
  status: string | null;
  error: unknown | null;
  createdAt: string;
  videoUrl: string | null;
  extraction: {
    id: string;
    fps: number | null;
    side: string | null;
    phases: Record<string, number>;
    metrics: unknown;
    canonicalYawDegrees: number | null;
  } | null;
  diffs: unknown | null;
  coachOutput: unknown | null;
  stillUrls: Partial<Record<Phase, string | null>> | null;
  reference: {
    videoUrl: string | null;
    stillUrls: Partial<Record<Phase, string | null>> | null;
  } | null;
}

/** Computed once per skill, reused across every attempt in a list response -
 * every attempt for a skill shows the same reference clip (see
 * SupabaseStore.getPrimaryReferenceClip's own doc comment for why there
 * isn't a per-attempt "matched" one anymore), so there is no reason to
 * re-mint the same two signed URLs once per row. */
async function loadReferenceMedia(store: SupabaseStore, skill: string): Promise<AttemptView['reference']> {
  const clip = await store.getPrimaryReferenceClip(skill);
  if (!clip) return null;
  const extraction = await store.getLatestPoseExtraction(clip.id);
  const [videoUrl, stillUrls] = await Promise.all([
    videoUrlFor(store, clip.storage_path),
    extraction ? stillUrlsFor(store, skill, extraction.id) : Promise.resolve(null),
  ]);
  return { videoUrl, stillUrls };
}

/**
 * `knownEvaluation` lets a caller that already has the right evaluation row
 * (the list endpoint does, from listAttemptEvaluationsForSkill) pass it
 * straight through instead of this function re-deriving it. When omitted
 * (the single-attempt endpoint), looks it up by extraction id specifically -
 * NOT "latest for skill", which is wrong for every attempt except the
 * newest one (a real bug caught in testing: every older attempt in the
 * history list was rendering with diffs/coachOutput silently null).
 */
async function buildAttemptView(
  store: SupabaseStore,
  clip: VideoClipRow,
  reference: AttemptView['reference'],
  knownEvaluation?: AttemptEvaluationRow | null,
): Promise<AttemptView> {
  const extraction = await store.getLatestPoseExtraction(clip.id);
  const [videoUrl, stillUrls] = await Promise.all([
    videoUrlFor(store, clip.storage_path),
    extraction ? stillUrlsFor(store, clip.skill, extraction.id) : Promise.resolve(null),
  ]);

  let diffs: unknown = null;
  let coachOutput: unknown = null;
  if (extraction) {
    const evaluation = knownEvaluation !== undefined ? knownEvaluation : await store.getAttemptEvaluationByExtractionId(extraction.id);
    if (evaluation) {
      diffs = evaluation.diffs;
      coachOutput = evaluation.coach_output;
    }
  }

  return {
    attemptId: clip.id,
    skill: clip.skill,
    status: clip.processing_status,
    error: clip.processing_error,
    createdAt: clip.created_at,
    videoUrl,
    extraction: extraction && {
      id: extraction.id,
      fps: extraction.fps,
      side: extraction.shooting_side,
      phases: extraction.key_frames,
      metrics: extraction.features,
      canonicalYawDegrees: extraction.canonical_yaw_degrees,
    },
    diffs,
    coachOutput,
    stillUrls,
    reference,
  };
}

// expo-camera writes .mov on iOS, not .mp4 - the storage path has to match
// the clip's REAL container format (see app/lib/attemptPaths.ts's own doc
// comment for the downstream reason this matters) or playback breaks later.
// Allowlisted rather than trusted verbatim - this becomes part of a Storage
// object path.
const ALLOWED_VIDEO_EXTENSIONS = new Set(['mov', 'mp4', 'm4v']);

export function registerAttemptRoutes(app: FastifyInstance, store: SupabaseStore, queue: QueueStore): void {
  // Creates the video_clips row - nothing runs yet. `storagePath` is still
  // computed and stored (the column is NOT NULL, and this repo's own rule is
  // every path goes through paths.ts, never an inline string) but, as of
  // ADR 0015, nothing ever writes an object there for an attempt: the video
  // stays on-device, so no upload URL is minted for it. This is known,
  // slightly-mismatched-with-the-column's-name debt, not an oversight -
  // fully retiring video_clips.storage_path for attempts is a schema change
  // out of scope for this pass.
  app.post<{ Body: { skill: string; extension?: string } }>('/v1/attempts', async (req, reply) => {
    const { skill, extension } = req.body;
    if (!skill) return reply.code(400).send({ error: 'missing skill' });
    const ext = (extension ?? 'mov').toLowerCase();
    if (!ALLOWED_VIDEO_EXTENSIONS.has(ext)) return reply.code(400).send({ error: `unsupported extension "${extension}"` });

    const storagePath = videoClipPath(skill, 'attempt', `${Date.now()}.${ext}`);
    const clip = await store.createVideoClip({ skill, role: 'attempt', storagePath, processingStatus: 'pending' });

    return reply.code(201).send({ attemptId: clip.id });
  });

  // The app calls this once its 4 stillUploadUrls PUTs (from
  // submit-extraction's response) all succeed - not a video PUT, ADR 0015
  // means one never happens. Extraction already happened on-device and
  // independently of this route; this just enqueues base-still rendering
  // now that the raw stills it needs are actually in Storage.
  app.post<{ Params: { id: string } }>('/v1/attempts/:id/submit', async (req, reply) => {
    const clip = await store.getVideoClipById(req.params.id);
    if (!clip || clip.role !== 'attempt') return reply.code(404).send({ error: 'no such attempt' });

    await queue.send(RENDER_STILLS_JOBS_QUEUE, { clipId: clip.id, skill: clip.skill });

    return reply.send({ status: 'stills uploaded' });
  });

  // ADR 0015: the app calls this with landmarks already extracted on-device,
  // independent of the video upload above. Re-runs `analyzeAttempt` here
  // rather than trusting the client's result - the one integrity guarantee
  // worth keeping with no auth yet. No worker in the loop for this step
  // (the math is 2-5ms, not worth a queue); enqueues evaluate_jobs directly.
  app.post<{ Params: { id: string }; Body: { skill: string; landmarks: FrameLandmarks[] } }>(
    '/v1/attempts/:id/submit-extraction',
    async (req, reply) => {
      const clip = await store.getVideoClipById(req.params.id);
      if (!clip || clip.role !== 'attempt') return reply.code(404).send({ error: 'no such attempt' });

      const { skill, landmarks } = req.body;
      if (!skill || !Array.isArray(landmarks)) return reply.code(400).send({ error: 'missing skill or landmarks' });

      await store.updateProcessingStatus(clip.id, 'processing');

      const band = await store.getReferenceBand(skill);
      if (!band) {
        await store.updateProcessingStatus(clip.id, 'error', `no reference_bands row for skill "${skill}"`);
        return reply.code(500).send({ error: 'no reference band for this skill' });
      }

      const result = analyzeAttempt(landmarks, band.metrics, lateralityConfigFor(skill));
      if (!result.valid) {
        await store.updateProcessingStatus(clip.id, 'invalid', result.validity);
        return reply.send({ status: 'invalid', validity: result.validity });
      }

      const extraction = await store.createPoseExtraction({
        clipId: clip.id,
        fps: result.fps,
        canonicalYawDegrees: result.canonicalYawDegrees,
        shootingSide: result.side,
        keyFrames: result.phases,
        features: result.metrics,
        landmarks,
        extractionSource: 'ios_ondevice',
      });

      await store.updateProcessingStatus(clip.id, 'analyzing');
      await queue.send(EVALUATE_JOBS_QUEUE, { extractionId: extraction.id, clipId: clip.id, skill });

      const stillUploadUrls = await mintStillUploadUrls(store, skill, clip.id);
      return reply.send({ status: 'analyzing', extractionId: extraction.id, stillUploadUrls });
    },
  );

  // What the app polls every ~2s until status is complete/invalid/error.
  app.get<{ Params: { id: string } }>('/v1/attempts/:id', async (req, reply) => {
    const clip = await store.getVideoClipById(req.params.id);
    if (!clip || clip.role !== 'attempt') return reply.code(404).send({ error: 'no such attempt' });

    const reference = await loadReferenceMedia(store, clip.skill);
    return reply.send(await buildAttemptView(store, clip, reference));
  });

  // Past attempts, newest first - the history list. Full detail per row
  // (not a lightweight summary): at today's data volumes a second
  // GET /v1/attempts/:id per card the app already has full data for would
  // just be N wasted round trips.
  app.get<{ Querystring: { skill?: string; limit?: string } }>('/v1/attempts', async (req, reply) => {
    const { skill, limit } = req.query;
    if (!skill) return reply.code(400).send({ error: 'missing ?skill=' });

    const evaluations = await store.listAttemptEvaluationsForSkill(skill, limit ? Number(limit) : 50);
    const reference = await loadReferenceMedia(store, skill);

    const pairs = await Promise.all(
      evaluations.map(async (evaluation) => {
        const extraction = await store.getPoseExtractionById(evaluation.pose_extraction_id);
        const clip = extraction ? await store.getVideoClipById(extraction.clip_id) : null;
        return clip ? { clip, evaluation } : null;
      }),
    );
    const views = await Promise.all(
      pairs.filter((p): p is NonNullable<typeof p> => !!p).map(({ clip, evaluation }) => buildAttemptView(store, clip, reference, evaluation)),
    );

    return reply.send(views);
  });
}
