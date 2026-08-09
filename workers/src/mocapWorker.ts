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
import { analyzeAttempt, type LateralityConfig } from 'pipeline';
import { SupabaseStore, QueueStore, VIDEO_CLIPS_BUCKET } from 'supabase-client';
import { extractClipLandmarks, isExtractorInstalled, MISSING_VENV_MESSAGE } from 'scripts/pythonExtraction.ts';
import { probeVideo } from 'scripts/probeVideo.ts';
import { renderKeyFrameStills } from 'scripts/renderKeyFrameStills.ts';
import { runQueueLoop } from './queueLoop';

const HERE = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(HERE, '..', '..', 'scripts', '.env') });

const EXTRACT_JOBS_QUEUE = 'extract_jobs';
const EVALUATE_JOBS_QUEUE = 'evaluate_jobs';
// One native decode pass (~5-10s worst case) plus still rendering sits well
// under this. Was 120s when extraction ran in the browser harness; lowered
// with Richard's ADR 0012 measurements, kept as the merge of #38 and 0012.
const VISIBILITY_TIMEOUT_SECONDS = 60;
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
}

/**
 * Handles one extract_jobs message. Exported and dependency-injected so
 * this is unit-testable without a real Supabase project - see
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
export async function processExtractJob({ store, queue }: ExtractJobDeps, { clipId, skill }: ExtractJob): Promise<void> {
  fs.mkdirSync(TMP_DIR, { recursive: true });

  const clip = await store.getVideoClipById(clipId);
  if (!clip) {
    console.error(`mocapWorker: video_clips ${clipId} not found - skipping`);
    return;
  }

  // Extension must match the clip's real container format (api/'s
  // POST /v1/attempts already validated it against an allowlist when
  // building storage_path) - ffprobe and OpenCV both dispatch on the
  // container, and a .mov written as .mp4 can fail to decode.
  const extension = clip.storage_path.split('.').pop() ?? 'mov';
  const tempPath = path.join(TMP_DIR, `${clipId}.${extension}`);
  try {
    const videoBytes = await store.downloadObject(VIDEO_CLIPS_BUCKET, clip.storage_path);
    fs.writeFileSync(tempPath, Buffer.from(videoBytes));

    // ffprobe stays the frame-rate authority (probeVideo.ts's own comment
    // calls it ground truth) and is passed to the extractor rather than
    // letting it fall back to OpenCV's CAP_PROP_FPS - see
    // pythonExtraction.ts's `fps` option for why the swap deliberately
    // changes only the pose engine.
    const probe = await probeVideo(tempPath);
    const { frames } = await extractClipLandmarks(tempPath, {
      fps: probe.fps,
      onDiagnostic: (line) => console.log(`  ${line}`),
    });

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
  //
  // No browser session and no static server any more: the extractor takes a
  // filesystem path, so the whole "serve the temp video over HTTP so a
  // <video> element can seek it same-origin" apparatus is gone, along with
  // its port, its SIGINT teardown, and Chromium's CONTEXT_LOST_WEBGL
  // failure mode.
  if (!isExtractorInstalled()) {
    console.error(MISSING_VENV_MESSAGE);
    process.exit(1);
  }

  const store = new SupabaseStore('service');
  const queue = new QueueStore();

  await runQueueLoop<ExtractJob>(queue, EXTRACT_JOBS_QUEUE, VISIBILITY_TIMEOUT_SECONDS, (job) => processExtractJob({ store, queue }, job));
}

// Only runs when this file is executed directly (`npm run mocap-worker`) -
// importing it (test/mocapWorker.test.ts does, for processExtractJob) must
// NOT have the side effect of opening a real Supabase connection and
// possibly process.exit(1)-ing.
if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
