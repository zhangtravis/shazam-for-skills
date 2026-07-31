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
import type { Phase } from 'pipeline';
import { SupabaseStore, VIDEO_CLIPS_BUCKET, RENDERED_FRAMES_BUCKET, renderedFramePath, type SkillId } from 'supabase-client';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(HERE, 'public');

// Reuses scripts/.env rather than requiring a second copy of the same
// SUPABASE_URL/SUPABASE_SECRET_KEY - one place to rotate credentials.
dotenv.config({ path: path.join(HERE, '..', '..', 'scripts', '.env') });

const PORT = Number(process.env.REVIEW_PORT) || 4500;
const SIGNED_URL_TTL_SECONDS = 3600;
const PHASES: Phase[] = ['setup', 'dip', 'release', 'followThrough'];

const store = new SupabaseStore('service');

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
