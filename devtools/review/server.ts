// Local review tool: browse reference clips and attempts - metrics, diffs,
// coach feedback, rendered stills - without an app or API service. Reads
// with the service-role key (bypasses RLS by design, same as every other
// script/) and mints short-lived signed URLs per request for video/stills,
// so nothing here needs public buckets or a signed-in user.
//
// Run: npm start --workspace devtools-review, then open http://localhost:4500
//
// This directory (devtools/) is a standing collection of tools like this
// one - see devtools/README.md before adding a second tool here.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import type { Page } from 'playwright';
import type { Phase, LateralityConfig, FrameLandmarks } from 'pipeline';
import { generateFeedback, type DrillSpec, type SkillConfig } from 'coach';
import {
  SupabaseStore,
  VIDEO_CLIPS_BUCKET,
  RENDERED_FRAMES_BUCKET,
  renderedFramePath,
  videoClipPath,
  type SkillId,
  type AttemptEvaluationRow,
} from 'supabase-client';
import { openExtractionSession, extractClipLandmarks } from 'scripts/browserExtraction.ts';
import { probeVideo } from 'scripts/probeVideo.ts';
import { renderKeyFrameStills } from 'scripts/renderKeyFrameStills.ts';
import { startStaticServer } from 'scripts/staticServer.ts';
import { runStages, type StageResult } from './stages';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(HERE, 'public');
const STILLS_WORK_DIR = path.join(HERE, 'output', 'rendered_frames');
const REPO_ROOT = path.join(HERE, '..', '..');
// Lives under scripts/downloads/ (already entirely gitignored) rather than
// devtools/review/output/ - it needs to be reachable from the repo-root
// static server started below, which serves from repo root same as
// mocapWorker.ts's own _worker_tmp convention. The URL prefix is DERIVED
// from the directory, not a second literal, so the two can't drift apart.
const LIVE_UPLOADS_DIR = path.join(REPO_ROOT, 'scripts', 'downloads', '_devtool_live');
const LIVE_UPLOADS_URL_PREFIX = path.relative(REPO_ROOT, LIVE_UPLOADS_DIR).split(path.sep).join('/');

// Reuses scripts/.env rather than requiring a second copy of the same
// SUPABASE_URL/SUPABASE_SECRET_KEY - one place to rotate credentials.
dotenv.config({ path: path.join(HERE, '..', '..', 'scripts', '.env') });

const PORT = Number(process.env.REVIEW_PORT) || 4500;
const SIGNED_URL_TTL_SECONDS = 3600;
const PHASES: Phase[] = ['setup', 'dip', 'release', 'followThrough'];

const store = new SupabaseStore('service');

// Same read-content/skills.json-once pattern as workers/src/mocapWorker.ts's
// own `lateralityConfigFor` - kept as a small duplicate rather than a shared
// import, since that file's copy lives next to worker-only concerns.
const skillsPath = path.join(HERE, '..', '..', 'content', 'skills.json');
const lateralityConfigs = new Map<string, LateralityConfig>();
function lateralityConfigFor(skill: string): LateralityConfig {
  if (!lateralityConfigs.has(skill)) {
    const all = JSON.parse(fs.readFileSync(skillsPath, 'utf8')) as { id: string; laterality: LateralityConfig };
    lateralityConfigs.set(all.id, all.laterality);
  }
  const config = lateralityConfigs.get(skill);
  if (!config) throw new Error(`devtools/review: no laterality config for skill "${skill}"`);
  return config;
}

// Same pattern as workers/src/coachWorker.ts's own `loadSkillConfig`.
const skillConfigs = new Map<string, SkillConfig>();
function skillConfigFor(skill: string): SkillConfig {
  if (!skillConfigs.has(skill)) {
    const entry = JSON.parse(fs.readFileSync(skillsPath, 'utf8')) as {
      id: string;
      name: string;
      instructions: string[];
      drillCatalog: DrillSpec[];
    };
    skillConfigs.set(entry.id, { id: entry.id, name: entry.name, instructions: entry.instructions, drills: entry.drillCatalog });
  }
  const config = skillConfigs.get(skill);
  if (!config) throw new Error(`devtools/review: no content/skills.json entry for skill "${skill}"`);
  return config;
}

/** Same logic as scripts/analyzeAttempt.ts's/workers/src/coachWorker.ts's
 * own `derivePriorFlaws` - kept as a small duplicate per this repo's own
 * convention (see coachWorker.ts's identical comment) rather than a shared
 * import from a file whose `main()` runs unconditionally at module scope. */
function derivePriorFlaws(previous: AttemptEvaluationRow | null): string[] | null {
  if (!previous) return null;
  const perPhase = previous.coach_output.perPhaseFeedback as Partial<Record<Phase, { feedback: string; priorityJoint: string | null }>>;
  const flaws = Object.values(perPhase)
    .filter((p): p is { feedback: string; priorityJoint: string } => !!p && p.priorityJoint !== null)
    .map((p) => p.feedback);
  return flaws.length > 0 ? flaws : null;
}

// Same three extensions as api/src/routes/attempts.ts's own
// ALLOWED_VIDEO_EXTENSIONS - the allowlist is derived from this map's own
// keys rather than a second literal Set, so the two can't drift apart.
const UPLOAD_MIME: Record<string, string> = { mov: 'video/quicktime', mp4: 'video/mp4', m4v: 'video/x-m4v' };
const ALLOWED_UPLOAD_EXTENSIONS = new Set(Object.keys(UPLOAD_MIME));
// A live upload is read fully into memory before it touches disk/Storage -
// fine for a local, single-user devtool handling phone-shot clips, but not
// unbounded. 500MB comfortably covers a multi-minute 4K clip.
const MAX_UPLOAD_BYTES = 500 * 1024 * 1024;

// One shared browser/page for the process lifetime, opened lazily on the
// first live-run rather than at server startup (most `npm start` sessions
// never touch live-run at all) - matches mocapWorker.ts's single long-lived
// session, not a fresh browser per upload. Safe to reuse across clips: the
// PoseLandmarker instance itself is created fresh per call INSIDE
// extract.html's `extractLandmarks` (see that file's own comment on why),
// so nothing about VIDEO-mode's monotonic-timestamp requirement leaks
// across live-runs sharing this one page.
//
// extract.html and its MediaPipe assets (/node_modules/@mediapipe/...,
// /scripts/models/*.task) only exist under the REPO ROOT, not this server's
// own PUBLIC_DIR (devtools/review/public/) - so this needs its own
// repo-root static server, exactly like workers/src/mocapWorker.ts's own
// `startStaticServer(EXTRACT_PORT)` call, on yet another distinct port.
// Serving the live-uploaded temp video from this SAME server (not a
// separate route on this file's own PORT) also sidesteps a real
// cross-origin canvas-tainting risk: MediaPipe's WASM delegate reads pixel
// data from the <video> element, which browsers can restrict for a
// cross-origin, non-CORS-headers video source.
const DEVTOOL_EXTRACT_PORT = Number(process.env.DEVTOOL_EXTRACT_PORT) || 8937;
let extractionSession: Promise<{ browser: import('playwright').Browser; page: Page }> | null = null;
function ensureExtractionSession() {
  if (!extractionSession) {
    startStaticServer(DEVTOOL_EXTRACT_PORT);
    extractionSession = openExtractionSession(`http://localhost:${DEVTOOL_EXTRACT_PORT}`);
  }
  return extractionSession;
}

/** Signed URLs 404 for a still that was never rendered (e.g. an
 * undetected key frame, or an extraction from before this tool existed) -
 * that's an expected, common case here, not a server error. */
async function trySignedUrl(bucket: string, objectPath: string): Promise<string | null> {
  try {
    return await store.createSignedUrl(bucket, objectPath, SIGNED_URL_TTL_SECONDS);
  } catch {
    return null;
  }
}

async function stillUrlsFor(skill: SkillId, extractionId: string): Promise<Partial<Record<Phase, string | null>>> {
  const entries = await Promise.all(
    PHASES.map(async (phase) => [phase, await trySignedUrl(RENDERED_FRAMES_BUCKET, renderedFramePath(skill, extractionId, phase))] as const),
  );
  return Object.fromEntries(entries);
}

function inBandSummary(diffs: Record<string, { inBand: boolean }> | null | undefined) {
  const values = Object.values(diffs ?? {});
  return { inBand: values.filter((d) => d.inBand).length, total: values.length };
}

// ---------------------------------------------------------------- API handlers

async function listSkills() {
  return store.listSkills();
}

async function listReferenceClips(skill: SkillId) {
  const clips = await store.getVideoClips(skill, 'reference');
  return Promise.all(
    clips.map(async (clip) => {
      const extraction = await store.getLatestPoseExtraction(clip.id);
      const [videoUrl, stillUrls] = await Promise.all([
        trySignedUrl(VIDEO_CLIPS_BUCKET, clip.storage_path),
        extraction ? stillUrlsFor(skill, extraction.id) : Promise.resolve({}),
      ]);
      return {
        clipId: clip.id,
        label: clip.label,
        createdAt: clip.created_at,
        extraction: extraction && {
          id: extraction.id,
          fps: extraction.fps,
          canonicalYawDegrees: extraction.canonical_yaw_degrees,
          side: extraction.shooting_side,
          phases: extraction.key_frames,
          metrics: extraction.features,
          createdAt: extraction.created_at,
        },
        videoUrl,
        stillUrls,
      };
    }),
  );
}

async function getReferenceBand(skill: SkillId) {
  return store.getReferenceBand(skill);
}

async function listAttempts(skill: SkillId) {
  const evaluations = await store.listAttemptEvaluationsForSkill(skill, 100);
  return evaluations.map((e) => ({
    evaluationId: e.id,
    poseExtractionId: e.pose_extraction_id,
    createdAt: e.created_at,
    coachSource: e.coach_output.source,
    overallFeedback: e.coach_output.overallFeedback,
    previousEvaluationId: e.previous_evaluation_id,
    ...inBandSummary(e.diffs as unknown as Record<string, { inBand: boolean }>),
  }));
}

async function getAttemptDetail(skill: SkillId, evaluationId: string) {
  const evaluation = await store.getAttemptEvaluationById(evaluationId);
  if (!evaluation) return null;
  const extraction = await store.getPoseExtractionById(evaluation.pose_extraction_id);
  if (!extraction) return null;
  const clip = await store.getVideoClipById(extraction.clip_id);
  const [videoUrl, stillUrls, referenceBand] = await Promise.all([
    clip ? trySignedUrl(VIDEO_CLIPS_BUCKET, clip.storage_path) : Promise.resolve(null),
    stillUrlsFor(skill, extraction.id),
    store.getReferenceBand(skill),
  ]);
  return {
    evaluation,
    extraction: {
      id: extraction.id,
      fps: extraction.fps,
      canonicalYawDegrees: extraction.canonical_yaw_degrees,
      side: extraction.shooting_side,
      phases: extraction.key_frames,
      metrics: extraction.features,
      createdAt: extraction.created_at,
    },
    clip: clip && { id: clip.id, label: clip.label, createdAt: clip.created_at },
    videoUrl,
    stillUrls,
    referenceBand: referenceBand?.metrics ?? null,
  };
}

// ---------------------------------------------------------------- stage-by-stage debugger

/** Builds the two stages `runStages` deliberately never runs (see stages.ts's
 * own top comment) from already-stored data - reused by both the historical
 * re-derivation endpoints below and the live-run SSE route once a real
 * coach call/render has actually happened. */
function feedbackStage(coachOutput: { source: string; overallFeedback: string; drillNames: string[] }): StageResult {
  return {
    name: 'feedback',
    label: 'Feedback generation',
    status: 'ok',
    summary: `${coachOutput.source === 'claude' ? 'Claude' : 'fallback'}: ${coachOutput.drillNames.length} drill(s) recommended`,
    data: coachOutput,
  };
}

function renderingStage(stillUrls: Partial<Record<Phase, string | null>>): StageResult {
  const rendered = Object.values(stillUrls).filter(Boolean).length;
  return {
    name: 'rendering',
    label: 'Rendering',
    status: rendered === PHASES.length ? 'ok' : rendered > 0 ? 'warn' : 'fail',
    summary: `${rendered}/${PHASES.length} key-frame stills rendered`,
    data: { stillUrls },
  };
}

async function getReferenceClipStages(skill: SkillId, clipId: string) {
  const extraction = await store.getLatestPoseExtraction(clipId);
  if (!extraction) return null;
  const clip = await store.getVideoClipById(clipId);
  const videoUrl = clip ? await trySignedUrl(VIDEO_CLIPS_BUCKET, clip.storage_path) : null;
  const { stages } = runStages(extraction.landmarks, { lateralityConfig: lateralityConfigFor(skill), referenceBand: null, isReference: true });
  // Reference clips get base skeleton stills too (renderExtractionStills.ts,
  // no priorityJointFor - a reference has nothing to flag) - append the same
  // "rendering" stage attempts get, so the already-rendered artifact shows
  // up here instead of nowhere.
  if (stages.some((s) => s.name === 'metrics')) {
    stages.push(renderingStage(await stillUrlsFor(skill, extraction.id)));
  }
  return { stages, videoUrl };
}

async function getAttemptStages(skill: SkillId, evaluationId: string) {
  const evaluation = await store.getAttemptEvaluationById(evaluationId);
  if (!evaluation) return null;
  const extraction = await store.getPoseExtractionById(evaluation.pose_extraction_id);
  if (!extraction) return null;
  const band = await store.getReferenceBand(skill);

  const { stages } = runStages(extraction.landmarks, {
    lateralityConfig: lateralityConfigFor(skill),
    referenceBand: band ? { metrics: band.metrics } : null,
    isReference: false,
  });

  // Only append the two stored-data stages if the pipeline actually reached
  // them - a re-derivation that stops early (e.g. the underlying validity
  // gate) has nothing to attach feedback/rendering to.
  const reachedMetrics = stages.some((s) => s.name === 'metrics');
  if (reachedMetrics) {
    stages.push(feedbackStage(evaluation.coach_output));
    stages.push(renderingStage(await stillUrlsFor(skill, extraction.id)));
  }

  const clip = await store.getVideoClipById(extraction.clip_id);
  const videoUrl = clip ? await trySignedUrl(VIDEO_CLIPS_BUCKET, clip.storage_path) : null;
  return { stages, videoUrl };
}

/**
 * Runs a fresh video through the real pipeline synchronously, in-process,
 * streaming one SSE `data:` event per stage as it completes - the live-run
 * counterpart to `getReferenceClipStages`/`getAttemptStages` above, but
 * driven by a just-uploaded file instead of stored landmarks. Persists
 * exactly like a real attempt (`createVideoClip`/`createPoseExtraction`/
 * `createAttemptEvaluation`/`renderKeyFrameStills`, same calls
 * mocapWorker.ts/coachWorker.ts make) so it shows up afterward in the
 * ordinary Attempts list too - see stages.ts's own top comment for why this
 * whole approach (direct pipeline calls, not the real queue) was chosen.
 *
 * Single-pass rendering, not the real workers' two-pass base-then-flaw-
 * callout split: that split exists so the app can show base stills to a
 * user who's still waiting on the coach call. Here everything streams
 * through one continuous SSE response anyway, so there's no "still waiting"
 * gap to fill - render once, after the priority-joint pick is already known.
 */
async function handleLiveRun(req: http.IncomingMessage, res: http.ServerResponse, skill: SkillId, filename: string): Promise<void> {
  const extension = (filename.split('.').pop() || '').toLowerCase();
  if (!ALLOWED_UPLOAD_EXTENSIONS.has(extension)) {
    return sendJson(res, 400, { error: `unsupported extension "${extension}" - expected one of ${[...ALLOWED_UPLOAD_EXTENSIONS].join(', ')}` });
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  const emit = (event: unknown) => res.write(`data: ${JSON.stringify(event)}\n\n`);

  const tempFilename = `live_${Date.now()}.${extension}`;
  const tempPath = path.join(LIVE_UPLOADS_DIR, tempFilename);

  let clipId: string | null = null;
  try {
    // Fail fast: extraction + persistence below is real work (15-30s+ a
    // Claude call) - no point starting any of it if there's nothing to diff
    // or coach against.
    const band = await store.getReferenceBand(skill);
    if (!band) throw new Error(`no reference_bands row for skill "${skill}" - run "npm run extract-references" first`);

    const chunks: Buffer[] = [];
    let receivedBytes = 0;
    for await (const chunk of req as AsyncIterable<Buffer>) {
      receivedBytes += chunk.length;
      if (receivedBytes > MAX_UPLOAD_BYTES) throw new Error(`upload exceeds ${MAX_UPLOAD_BYTES / (1024 * 1024)}MB limit`);
      chunks.push(chunk);
    }
    const videoBytes = Buffer.concat(chunks);
    fs.mkdirSync(LIVE_UPLOADS_DIR, { recursive: true });
    fs.writeFileSync(tempPath, videoBytes);

    const storagePath = videoClipPath(skill, 'attempt', `devtool-live-${Date.now()}.${extension}`);
    await store.uploadObject(VIDEO_CLIPS_BUCKET, storagePath, videoBytes, UPLOAD_MIME[extension] ?? 'application/octet-stream');
    const clip = await store.createVideoClip({ skill, role: 'attempt', storagePath, processingStatus: 'processing' });
    clipId = clip.id;
    emit({ event: 'started', clipId });

    emit({ name: 'extraction', label: 'Pose extraction', status: 'running', summary: 'extracting…', data: null });
    const probe = await probeVideo(tempPath);
    const { page } = await ensureExtractionSession();
    const videoUrl = `http://localhost:${DEVTOOL_EXTRACT_PORT}/${LIVE_UPLOADS_URL_PREFIX}/${tempFilename}`;
    const rawResults = await extractClipLandmarks(page, videoUrl, probe.fps, probe.frameCount);
    const frames: FrameLandmarks[] = rawResults.map((r) => ({
      frameIdx: r.frameIdx,
      timestampMs: r.timestampMs,
      detected: !!r.detected,
      image: r.image as FrameLandmarks['image'],
      world: r.world as FrameLandmarks['world'],
    }));

    const run = runStages(
      frames,
      { lateralityConfig: lateralityConfigFor(skill), referenceBand: { metrics: band.metrics }, isReference: false },
      emit,
    );

    // stages.ts sets side/fps/canonicalYawDegrees/phases strictly BEFORE
    // metrics in every code path that reaches metrics at all (see its own
    // sequential structure) - `metrics` alone is therefore a valid sentinel
    // for "every earlier field is also populated," matching the same
    // `reachedMetrics` sentinel getAttemptStages above already uses.
    if (!run.metrics) {
      const failed = run.stages[run.stages.length - 1];
      await store.updateProcessingStatus(clipId, 'invalid', failed.data);
      emit({ event: 'done', ok: false, clipId, reason: failed.summary });
      res.end();
      return;
    }
    // `referenceBand` was passed non-null above, so the diff stage always
    // runs immediately after metrics with no gate in between - `diffs` is
    // therefore populated too, and reused here rather than recomputed.
    const { metrics, side, fps, phases, canonicalYawDegrees, diffs } = run as Required<typeof run>;

    const extraction = await store.createPoseExtraction({
      clipId,
      fps,
      canonicalYawDegrees,
      shootingSide: side,
      keyFrames: phases,
      features: metrics,
      landmarks: frames,
    });
    await store.updateProcessingStatus(clipId, 'analyzing');

    const previous = await store.getLatestAttemptEvaluationForSkill(skill);
    const feedback = await generateFeedback({ diff: diffs, skill: skillConfigFor(skill), priorFlaws: derivePriorFlaws(previous) });
    emit(feedbackStage(feedback));

    const evaluation = await store.createAttemptEvaluation({
      poseExtractionId: extraction.id,
      referenceBandId: band.id,
      previousEvaluationId: previous?.id ?? null,
      diffs,
      coachOutput: feedback,
      feedbackText: feedback.overallFeedback,
    });

    await renderKeyFrameStills({
      store,
      skill,
      extractionId: extraction.id,
      videoPath: tempPath,
      fps,
      landmarks: frames,
      phases,
      side,
      priorityJointFor: (phase) => feedback.perPhaseFeedback[phase]?.priorityJoint ?? null,
      workDir: STILLS_WORK_DIR,
    });
    emit(renderingStage(await stillUrlsFor(skill, extraction.id)));

    await store.updateProcessingStatus(clipId, 'complete');
    emit({ event: 'done', ok: true, clipId, evaluationId: evaluation.id });
    res.end();
  } catch (err) {
    console.error('live-run failed:', err);
    if (clipId) await store.updateProcessingStatus(clipId, 'error', err instanceof Error ? err.message : String(err)).catch(() => {});
    emit({ event: 'error', message: err instanceof Error ? err.message : String(err) });
    res.end();
  } finally {
    fs.rmSync(tempPath, { force: true });
  }
}

// ---------------------------------------------------------------- HTTP plumbing

const MIME: Record<string, string> = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
};

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) });
  res.end(payload);
}

function serveStatic(res: http.ServerResponse, pathname: string): void {
  const rel = pathname === '/' ? '/index.html' : pathname;
  const filePath = path.join(PUBLIC_DIR, rel);
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('forbidden');
    return;
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404);
      res.end('not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream' });
    res.end(data);
  });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', `http://localhost:${PORT}`);
  const skill = url.searchParams.get('skill') ?? undefined;

  if (req.method === 'POST' && url.pathname === '/api/live-run') {
    const filename = url.searchParams.get('filename') ?? 'upload.mov';
    if (!skill) return sendJson(res, 400, { error: 'missing ?skill=' });
    handleLiveRun(req, res, skill, filename).catch((err: unknown) => {
      console.error('live-run: unhandled error', err);
      try {
        res.end();
      } catch {
        /* response may already be closed */
      }
    });
    return;
  }

  if (!url.pathname.startsWith('/api/')) {
    serveStatic(res, url.pathname);
    return;
  }

  (async () => {
    if (url.pathname === '/api/skills') return sendJson(res, 200, await listSkills());
    if (!skill) return sendJson(res, 400, { error: 'missing ?skill=' });

    if (url.pathname === '/api/reference-clips') return sendJson(res, 200, await listReferenceClips(skill));
    if (url.pathname === '/api/reference-band') return sendJson(res, 200, await getReferenceBand(skill));
    if (url.pathname === '/api/attempts') return sendJson(res, 200, await listAttempts(skill));

    const referenceStagesMatch = url.pathname.match(/^\/api\/reference-clips\/([^/]+)\/stages$/);
    if (referenceStagesMatch) {
      const result = await getReferenceClipStages(skill, referenceStagesMatch[1]);
      if (!result) return sendJson(res, 404, { error: 'not found' });
      return sendJson(res, 200, result);
    }

    const attemptStagesMatch = url.pathname.match(/^\/api\/attempts\/([^/]+)\/stages$/);
    if (attemptStagesMatch) {
      const result = await getAttemptStages(skill, attemptStagesMatch[1]);
      if (!result) return sendJson(res, 404, { error: 'not found' });
      return sendJson(res, 200, result);
    }

    const attemptMatch = url.pathname.match(/^\/api\/attempts\/([^/]+)$/);
    if (attemptMatch) {
      const detail = await getAttemptDetail(skill, attemptMatch[1]);
      if (!detail) return sendJson(res, 404, { error: 'not found' });
      return sendJson(res, 200, detail);
    }

    sendJson(res, 404, { error: 'no such route' });
  })().catch((err: unknown) => {
    console.error(err);
    sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
  });
});

server.listen(PORT, () => console.log(`review devtool: http://localhost:${PORT}`));
