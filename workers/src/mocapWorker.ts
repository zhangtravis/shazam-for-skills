// Consumes extract_jobs: downloads an attempt's uploaded video, runs it
// through the same extraction + analyzeAttempt path scripts/analyzeAttempt.ts
// already proves out, persists the extraction, renders the BASE skeleton
// stills (no flaw callout - that needs coach output, which doesn't exist
// yet at this stage), and hands off to evaluate_jobs for coachWorker.ts.
//
// Run: npm run mocap-worker --workspace workers
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import type { Page } from 'playwright';
import { analyzeAttempt, type LateralityConfig, type FrameLandmarks } from 'pipeline';
import { SupabaseStore, QueueStore, VIDEO_CLIPS_BUCKET } from 'supabase-client';
import { openExtractionSession, extractClipLandmarks } from 'scripts/browserExtraction.ts';
import { startStaticServer } from 'scripts/staticServer.ts';
import { probeVideo } from 'scripts/probeVideo.ts';
import { renderKeyFrameStills } from 'scripts/renderKeyFrameStills.ts';
import { runQueueLoop } from './queueLoop';

const HERE = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(HERE, '..', '..', 'scripts', '.env') });

// A distinct port from `npm run server`'s 8934 - this worker runs its own
// static-file server instance so it never depends on a developer having
// the dev one up (see staticServer.ts's `startStaticServer` doc comment).
const EXTRACT_PORT = Number(process.env.WORKER_EXTRACT_PORT) || 8936;
const EXTRACT_JOBS_QUEUE = 'extract_jobs';
const EVALUATE_JOBS_QUEUE = 'evaluate_jobs';
const VISIBILITY_TIMEOUT_SECONDS = 120; // must comfortably exceed one clip's real extraction time (~20-30s)
const TMP_DIR = path.join(HERE, '..', '..', 'scripts', 'downloads', '_worker_tmp');
const STILLS_WORK_DIR = path.join(HERE, '..', 'output', 'rendered_frames');

interface ExtractJob {
  clipId: string;
  skill: string;
}

const skillsPath = path.join(HERE, '..', '..', 'content', 'skills.json');
const skillConfigs = new Map<string, LateralityConfig>();
function lateralityConfigFor(skill: string): LateralityConfig {
  if (!skillConfigs.has(skill)) {
    const all = JSON.parse(fs.readFileSync(skillsPath, 'utf8')) as { id: string; laterality: LateralityConfig };
    // Single-skill file today (content/skills.json is one object, not an
    // array) - this map exists so the day a second skill's file is added,
    // only this function's read needs to change, not every caller.
    skillConfigs.set(all.id, all.laterality);
  }
  const config = skillConfigs.get(skill);
  if (!config) throw new Error(`mocapWorker: no laterality config for skill "${skill}"`);
  return config;
}

export interface ExtractJobDeps {
  store: SupabaseStore;
  queue: QueueStore;
  page: Page;
  baseUrl: string;
}

/**
 * Handles one extract_jobs message. Exported and dependency-injected so
 * this is unit-testable without a real browser/Supabase project - see
 * test/mocapWorker.test.ts. Already wraps its whole body (download through
 * enqueueing evaluate_jobs) in one try/catch that records
 * processing_status='error' on failure - see coachWorker.ts's own doc
 * comment for the bug this shape exists to prevent, which this file did
 * NOT have (this one was correct from the start).
 *
 * `mkdirSync(TMP_DIR)` here, not only in `main()` below: this function is
 * the actual, tested, reusable surface (that's the whole point of the
 * dependency-injection above), and `main()` running it first is not a
 * guarantee this function can rely on - a fresh clone with no prior worker
 * run, or `TMP_DIR` getting cleaned while the worker is up, both reach this
 * function without `main()` having run again first. `recursive: true`
 * makes this idempotent and cheap enough to call on every job.
 */
export async function processExtractJob({ store, queue, page, baseUrl }: ExtractJobDeps, { clipId, skill }: ExtractJob): Promise<void> {
  fs.mkdirSync(TMP_DIR, { recursive: true });

  const clip = await store.getVideoClipById(clipId);
  if (!clip) {
    console.error(`mocapWorker: video_clips ${clipId} not found - skipping`);
    return;
  }

  // Extension must match the clip's real container format (api/'s
  // POST /v1/attempts already validated it against an allowlist when
  // building storage_path) - a .mov clip served as video/mp4 by the
  // static server's extension-based MIME lookup can fail to decode.
  const extension = clip.storage_path.split('.').pop() ?? 'mov';
  const tempFilename = `${clipId}.${extension}`;
  const tempPath = path.join(TMP_DIR, tempFilename);
  try {
    const videoBytes = await store.downloadObject(VIDEO_CLIPS_BUCKET, clip.storage_path);
    fs.writeFileSync(tempPath, Buffer.from(videoBytes));

    const probe = await probeVideo(tempPath);
    const rawResults = await extractClipLandmarks(page, `${baseUrl}/scripts/downloads/_worker_tmp/${tempFilename}`, probe.fps, probe.frameCount);
    const frames: FrameLandmarks[] = rawResults.map((r) => ({
      frameIdx: r.frameIdx,
      timestampMs: r.timestampMs,
      detected: !!r.detected,
      image: r.image as FrameLandmarks['image'],
      world: r.world as FrameLandmarks['world'],
    }));
    const detected = frames.filter((f) => f.detected).length;
    console.log(`  ${detected}/${frames.length} frames detected`);

    const band = await store.getReferenceBand(skill);
    if (!band) throw new Error(`mocapWorker: no reference_bands row for skill "${skill}"`);

    const result = analyzeAttempt(frames, band.metrics, lateralityConfigFor(skill));
    if (!result.valid) {
      console.warn(`  INVALID: ${result.validity.failure} - ${result.validity.message}`);
      await store.updateProcessingStatus(clipId, 'invalid', result.validity);
      return;
    }

    const extraction = await store.createPoseExtraction({
      clipId,
      fps: result.fps,
      canonicalYawDegrees: result.canonicalYawDegrees,
      shootingSide: result.side,
      keyFrames: result.phases,
      features: result.metrics,
      landmarks: frames,
    });
    console.log(`  pose_extractions.id=${extraction.id}`);

    // Base pass only - no priorityJointFor, matching renderKeyFrameStills'
    // own two-pass contract (docs/PIPELINE.md §11). coachWorker does pass 2.
    await renderKeyFrameStills({
      store,
      skill,
      extractionId: extraction.id,
      videoPath: tempPath,
      fps: result.fps,
      landmarks: frames,
      phases: result.phases,
      side: result.side,
      workDir: STILLS_WORK_DIR,
    });

    await store.updateProcessingStatus(clipId, 'analyzing');
    await queue.send(EVALUATE_JOBS_QUEUE, { extractionId: extraction.id, clipId, skill });
    console.log(`  -> evaluate_jobs`);
  } catch (err) {
    console.error(`mocapWorker: clip ${clipId} failed:`, err);
    await store.updateProcessingStatus(clipId, 'error', err instanceof Error ? err.message : String(err));
  } finally {
    fs.rmSync(tempPath, { force: true });
  }
}

async function main() {
  // Not mkdirSync(TMP_DIR) here - processExtractJob does it itself now, on
  // every call, for the reason its own doc comment gives.
  const server = startStaticServer(EXTRACT_PORT);
  const baseUrl = `http://localhost:${EXTRACT_PORT}`;
  const { browser, page } = await openExtractionSession(baseUrl);

  const store = new SupabaseStore('service');
  const queue = new QueueStore();

  process.on('SIGINT', async () => {
    await browser.close();
    server.close();
    process.exit(0);
  });

  await runQueueLoop<ExtractJob>(queue, EXTRACT_JOBS_QUEUE, VISIBILITY_TIMEOUT_SECONDS, (job) => processExtractJob({ store, queue, page, baseUrl }, job));
}

// Only runs when this file is executed directly (`npm run mocap-worker`) -
// importing it (test/mocapWorker.test.ts does, for processExtractJob) must
// NOT have the side effect of opening a real browser/Supabase connection
// and possibly process.exit(1)-ing. Same guard as staticServer.ts's own
// startStaticServer call, same reason.
if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
