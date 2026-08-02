import type { FastifyInstance } from 'fastify';
import { SupabaseStore, QueueStore, VIDEO_CLIPS_BUCKET, videoClipPath, type AttemptEvaluationRow, type VideoClipRow } from 'supabase-client';
import type { Phase } from 'pipeline';
import { stillUrlsFor, videoUrlFor } from '../media.js';

const EXTRACT_JOBS_QUEUE = 'extract_jobs';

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
  // Creates the video_clips row and a signed upload URL - nothing runs yet.
  app.post<{ Body: { skill: string; extension?: string } }>('/v1/attempts', async (req, reply) => {
    const { skill, extension } = req.body;
    if (!skill) return reply.code(400).send({ error: 'missing skill' });
    const ext = (extension ?? 'mov').toLowerCase();
    if (!ALLOWED_VIDEO_EXTENSIONS.has(ext)) return reply.code(400).send({ error: `unsupported extension "${extension}"` });

    const storagePath = videoClipPath(skill, 'attempt', `${Date.now()}.${ext}`);
    const clip = await store.createVideoClip({ skill, role: 'attempt', storagePath, processingStatus: 'pending' });
    const uploadUrl = await store.createSignedUploadUrl(VIDEO_CLIPS_BUCKET, storagePath);

    return reply.code(201).send({ attemptId: clip.id, uploadUrl });
  });

  // The app calls this once its PUT to uploadUrl succeeds - enqueues the
  // extract_jobs message the mocap worker is polling for.
  app.post<{ Params: { id: string } }>('/v1/attempts/:id/submit', async (req, reply) => {
    const clip = await store.getVideoClipById(req.params.id);
    if (!clip || clip.role !== 'attempt') return reply.code(404).send({ error: 'no such attempt' });

    await store.updateProcessingStatus(clip.id, 'processing');
    await queue.send(EXTRACT_JOBS_QUEUE, { clipId: clip.id, skill: clip.skill });

    return reply.send({ status: 'processing' });
  });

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
