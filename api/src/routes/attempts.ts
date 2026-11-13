import { analyzeAndPersistAttempt, ReferenceBandMissingError } from '../attemptSubmission.js';
import { applyTrackingTimeout } from './attemptTracking.js';
import { displayReferenceClip, referencePresentation } from 'skill-registry';
import type { FastifyInstance } from 'fastify';
import { SupabaseStore, QueueStore, RENDERED_FRAMES_BUCKET, videoClipPath, renderedFramePath, cleanFramePath, type AttemptEvaluationRow, type PoseExtractionSummary, type VideoClipRow } from 'supabase-client';
import { quantizeLandmarks, type FrameLandmarks, type Phase, type Phases } from 'pipeline';
import { loadSkill, listSkillIds } from 'skill-registry';
import { stillUrlsFor, stillUrlsForMany } from '../media.js';

/**
 * `POST /v1/attempts/:id/submit-extraction` carries EVERY frame's landmarks
 * as one JSON body, so its size grows linearly with clip length - measured
 * against a real 240-frame extraction, 5,020 bytes per frame. Fastify's 1 MiB
 * default (still the rule for every OTHER route - see server.ts) therefore
 * capped an attempt at ~209 frames, about 7 seconds at 30fps: a basketball
 * free throw fits, a golf swing does not, and the app hung on
 * FST_ERR_CTP_BODY_TOO_LARGE rather than surfacing it.
 *
 * Sized from the app's own cap, not a round guess: 20 seconds
 * (`MAX_ATTEMPT_DURATION_SECONDS`, app/lib/clipDuration.ts) at 60fps is 1,200
 * frames ~= 6.0 MB. 16 MiB leaves headroom for a higher frame rate while
 * still bounding an ingest that has no auth in front of it.
 */
const SUBMIT_EXTRACTION_BODY_LIMIT_BYTES = 16 * 1024 * 1024;

/** One signed upload URL per phase THIS attempt resolved, pointing straight
 * at `rendered-frames` - the app draws its own overlays now (issue #44) and
 * uploads finished PNGs, so there is no raw-still bucket and no worker in
 * between. Keyed by `pose_extractions.id`, not `video_clips.id`: unlike the
 * raw stills this replaces, these are written AFTER submit-extraction has
 * created the extraction row, so the id exists and `rendered-frames`' own
 * read policy (which scopes on exactly that id) applies unchanged.
 *
 * `upsert: true` because the app writes each path TWICE - base skeleton
 * first, then the same still re-drawn with the flaw callout once coaching
 * lands.
 *
 * `phases` comes from the analysis just run, never a hardcoded list: the app
 * iterates the KEYS of what this returns to decide what to render and
 * upload, and GET /v1/attempts signs by the extraction's own key_frames, so
 * a phase vocabulary invented here would break both ends at once. */
async function mintStillUploadUrls(store: SupabaseStore, skill: string, extractionId: string, phases: Phases, clean = false): Promise<Record<Phase, string>> {
  // No ensureBucket here: it listed every bucket on each submit and each
  // still-upload-urls call, and it let a request path create buckets. The
  // bucket is created by ingest/seed tooling (scripts/*.ts call ensureBucket)
  // and exists in every deployed project; a missing one fails loudly on the
  // signing call below rather than being conjured mid-request.
  const entries = await Promise.all(
    Object.keys(phases).map(
      async (phase) =>
        [phase, await store.createSignedUploadUrl(RENDERED_FRAMES_BUCKET, (clean ? cleanFramePath : renderedFramePath)(skill, extractionId, phase), { upsert: true })] as const,
    ),
  );
  return Object.fromEntries(entries) as Record<Phase, string>;
}

interface AttemptView {
  attemptId: string;
  skill: string;
  status: string | null;
  error: unknown | null;
  /** While `tracking`: the GPU tracker's latest report, null until its first
   * (the app shows "Starting the GPU" until then). Null in every other status. */
  trackingProgress: { stage: string; fraction: number } | null;
  createdAt: string;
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
    stillUrls: Partial<Record<Phase, string | null>> | null;
  } | null;
}

/** Computed once per skill, reused across every attempt in a list response -
 * every attempt for a skill shows the same reference clip (see
 * SupabaseStore.getPrimaryReferenceClip's own doc comment for why there
 * isn't a per-attempt "matched" one anymore).
 *
 * No video URLs, for the reference or the attempt: the app renders stills
 * only, and an attempt's video never leaves the phone (ADR 0015). Signing
 * them anyway cost a Storage request per poll, for an attempt one that
 * always failed. */
async function loadReferenceMedia(store: SupabaseStore, skill: string): Promise<AttemptView['reference']> {
  const clip = await displayReferenceClip(store, skill, loadSkill(skill).displayReferenceLabel);
  if (!clip) return null;
  const extraction = await store.getLatestPoseExtractionSummary(clip.id);
  const presentation = extraction ? referencePresentation(extraction.id, extraction.key_frames) : null;
  const stillUrls = presentation ? await stillUrlsFor(store, skill, presentation.renderId, presentation.phases) : null;
  return { stillUrls };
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
  const extraction = await store.getLatestPoseExtractionSummary(clip.id);
  const stillUrls = extraction ? await stillUrlsFor(store, clip.skill, extraction.id, extraction.key_frames) : null;

  let evaluation: AttemptEvaluationRow | null = null;
  if (extraction) {
    evaluation = knownEvaluation !== undefined ? knownEvaluation : await store.getAttemptEvaluationByExtractionId(extraction.id);
  }

  return assembleAttemptView({ clip, extraction, stillUrls, evaluation, reference });
}

/**
 * The pure half of `buildAttemptView` - given everything already fetched,
 * shape the response. Split out so the history list can fetch in BATCH (one
 * query for every clip, one signing request for every still) and still
 * produce byte-identical rows, instead of the list and single-attempt
 * endpoints growing two subtly different notions of an attempt.
 */
function assembleAttemptView({
  clip, extraction, stillUrls, evaluation, reference,
}: {
  clip: VideoClipRow;
  extraction: PoseExtractionSummary | null;
  stillUrls: Partial<Record<Phase, string | null>> | null;
  evaluation: AttemptEvaluationRow | null;
  reference: AttemptView['reference'];
}): AttemptView {
  const diffs = extraction && evaluation ? evaluation.diffs : null;
  const coachOutput = extraction && evaluation ? evaluation.coach_output : null;

  return {
    attemptId: clip.id,
    skill: clip.skill,
    status: clip.processing_status,
    error: clip.processing_error,
    trackingProgress: clip.processing_status === 'tracking' && clip.tracking_progress
      ? { stage: clip.tracking_progress.stage, fraction: clip.tracking_progress.fraction }
      : null,
    createdAt: clip.created_at,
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

export function registerAttemptRoutes(app: FastifyInstance, store: SupabaseStore, queue: QueueStore, options: { hosted?: boolean } = {}): void {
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
    if (typeof skill !== 'string' || !listSkillIds().includes(skill)) return reply.code(400).send({ error: 'unknown skill' });
    if (extension !== undefined && typeof extension !== 'string') return reply.code(400).send({ error: 'invalid extension' });
    const ext = (extension ?? 'mov').toLowerCase();
    if (!ALLOWED_VIDEO_EXTENSIONS.has(ext)) return reply.code(400).send({ error: `unsupported extension "${extension}"` });

    const storagePath = videoClipPath(skill, 'attempt', `${crypto.randomUUID()}.${ext}`);
    const clip = await store.createVideoClip({ skill, role: 'attempt', storagePath, processingStatus: 'pending' });

    return reply.code(201).send({ attemptId: clip.id });
  });

  // ADR 0015: the app calls this with landmarks already extracted on-device,
  // independent of the video upload above. Re-runs `analyzeAttempt` here
  // rather than trusting the client's result - the one integrity guarantee
  // worth keeping with no auth yet. No worker in the loop for this step
  // (the math is 2-5ms, not worth a queue); enqueues evaluate_jobs directly.
  app.post<{ Params: { id: string }; Body: { skill: string; landmarks: FrameLandmarks[] } }>(
    '/v1/attempts/:id/submit-extraction',
    { bodyLimit: SUBMIT_EXTRACTION_BODY_LIMIT_BYTES },
    async (req, reply) => {
      const clip = await store.getVideoClipById(req.params.id);
      if (!clip || clip.role !== 'attempt') return reply.code(404).send({ error: 'no such attempt' });
      // An attempt server tracking has started is the GPU tracker's alone,
      // whatever became of it: phone landmarks would mix two instruments, and
      // turning a failed tracking run into an extraction would re-track an
      // attempt R20 says is finished. `tracking_started_at` marks all of them.
      if (clip.processing_status === 'tracking' || clip.tracking_started_at) {
        return reply.code(409).send({ error: 'this attempt is measured by server tracking; it cannot take on-device landmarks' });
      }

      const sendStoredSubmission = async () => {
        const saved = await store.getLatestPoseExtractionSummary(clip.id);
        if (!saved) throw new Error('Queued attempt has no extraction');
        const stillUploadUrls = await mintStillUploadUrls(store, clip.skill, saved.id, saved.key_frames);
        return reply.send({ status: 'analyzing', extractionId: saved.id, stillUploadUrls });
      };
      if (options.hosted && ['analyzing', 'complete'].includes(clip.processing_status ?? '')) {
        return sendStoredSubmission();
      }
      const { skill } = req.body;
      if (!skill || !Array.isArray(req.body.landmarks)) return reply.code(400).send({ error: 'missing skill or landmarks' });
      // Analyze exactly what gets stored, and what the app analyzed on-device
      // (app/lib/onDeviceExtraction.ts quantizes too).
      const landmarks = quantizeLandmarks(req.body.landmarks);
      if (skill !== clip.skill) return reply.code(400).send({ error: 'skill does not match attempt' });
      if (!listSkillIds().includes(skill)) return reply.code(400).send({ error: 'unknown skill' });

      // The same analysis the tracker callback runs; phone landmarks carry no
      // object tracks.
      let submission;
      try {
        submission = await analyzeAndPersistAttempt({
          store, queue, clip, skill, tracks: { body: landmarks, objects: {} },
          extractionSource: 'ios_ondevice', tracksPath: null, hosted: !!options.hosted,
        });
      } catch (error) {
        if (error instanceof ReferenceBandMissingError) return reply.code(500).send({ error: error.message });
        throw error;
      }
      if (submission.status === 'invalid') return reply.send(submission);
      const extraction = submission.extraction;

      const stillUploadUrls = await mintStillUploadUrls(store, skill, extraction.id, extraction.key_frames);
      return reply.send({ status: 'analyzing', extractionId: extraction.id, stillUploadUrls });
    },
  );

  // Pass 2's upload URLs. A separate route rather than reusing
  // submit-extraction's response because a Supabase signed upload token is
  // SINGLE-USE: the callout render happens ~15s later, after coaching, and
  // needs its own set. Looks the extraction up rather than taking it from the
  // client - the app should not be trusted to name the storage prefix it
  // writes to.
  app.post<{ Params: { id: string } }>('/v1/attempts/:id/still-upload-urls', async (req, reply) => {
    const clip = await store.getVideoClipById(req.params.id);
    if (!clip || clip.role !== 'attempt') return reply.code(404).send({ error: 'no such attempt' });

    const extraction = await store.getLatestPoseExtractionSummary(clip.id);
    if (!extraction) return reply.code(404).send({ error: 'no extraction for this attempt yet' });

    const stillUploadUrls = await mintStillUploadUrls(store, clip.skill, extraction.id, extraction.key_frames);
    const cleanStillUploadUrls = (req.query as { clean?: string }).clean === '1'
      ? await mintStillUploadUrls(store, clip.skill, extraction.id, extraction.key_frames, true) : undefined;
    return reply.send({ stillUploadUrls, ...(cleanStillUploadUrls ? { cleanStillUploadUrls } : {}) });
  });

  // What the app polls every ~2s until status is complete/invalid/error.
  app.get<{ Params: { id: string } }>('/v1/attempts/:id', async (req, reply) => {
    const clip = await store.getVideoClipById(req.params.id);
    if (!clip || clip.role !== 'attempt') return reply.code(404).send({ error: 'no such attempt' });

    // A tracker job killed at its limit never calls back; the poll is what
    // turns that silence into an error the app can show.
    await applyTrackingTimeout(store, clip);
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

    // Batched end to end: this used to cost 176 Supabase round trips for 21
    // attempts (110 of them one-still-at-a-time signing) and ~4s. Everything
    // below is a fixed number of requests regardless of how many attempts
    // come back - see the "bounded round trips" test in api/test.
    const pageLimit = limit === undefined ? 50 : Number(limit);
    if (!Number.isInteger(pageLimit) || pageLimit < 1 || pageLimit > 100) return reply.code(400).send({ error: 'limit must be an integer from 1 to 100' });
    const evaluations = await store.listAttemptEvaluationsForSkill(skill, pageLimit);
    // `clipId` rides along on each evaluation from the join that already
    // filtered by skill, so no per-row extraction lookup is needed to find it.
    const clipIds = evaluations.map((evaluation) => evaluation.clipId);

    const [reference, clipsById, extractionsByClip] = await Promise.all([
      loadReferenceMedia(store, skill),
      store.getVideoClipsByIds(clipIds),
      store.getLatestPoseExtractionSummariesForClips(clipIds),
    ]);

    const rows = evaluations
      .map((evaluation) => ({ evaluation, clip: clipsById.get(evaluation.clipId) }))
      .filter((row): row is { evaluation: (typeof evaluations)[number]; clip: VideoClipRow } => !!row.clip);

    const stillUrlsByClip = await stillUrlsForMany(
      store,
      rows.flatMap(({ clip }) => {
        const extraction = extractionsByClip.get(clip.id);
        return extraction ? [{ key: clip.id, skill: clip.skill, extractionId: extraction.id, phases: extraction.key_frames }] : [];
      }),
    );

    const views = rows.map(({ clip, evaluation }) =>
      assembleAttemptView({
        clip,
        extraction: extractionsByClip.get(clip.id) ?? null,
        stillUrls: stillUrlsByClip.get(clip.id) ?? null,
        evaluation,
        reference,
      }),
    );

    return reply.send(views);
  });
}
