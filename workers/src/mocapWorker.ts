// Consumes extract_jobs: downloads an attempt's uploaded video, runs it
// through the same extraction + analyzeAttempt path scripts/analyzeAttempt.ts
// already proves out, persists the extraction, renders the BASE skeleton
// stills (no flaw callout - that needs coach output, which doesn't exist
// yet at this stage), and hands off to evaluate_jobs for coachWorker.ts.
//
// Extraction is the Python extractor (extractor/), not a headless-Chromium
// harness - see docs/decisions/0012-attempt-extraction-uses-python.md. Two
// things made this change, not just one: it is ~6-8x faster (measured: a
// 144-frame clip that took 22-33s per-frame-seeking in a browser takes
// 3.5-5s via one sequential native decode), and it CLOSES A LIVE
// CORRECTNESS BUG - scripts/ingestReferences.ts already extracts every
// reference clip with this same Python path, so an attempt measured with
// the browser harness was being diffed against a band built with a
// DIFFERENT instrument, which docs/ARCHITECTURE.md's own "one extraction
// runtime" section says a tolerance band must never be. #38 is done for the
// attempt path as of this change; only reference-clip extraction still had
// a browser-vs-Python split, and this removes it project-wide.
//
// Run: npm run mocap-worker --workspace workers
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { analyzeAttempt, type LateralityConfig } from 'pipeline';
import { SupabaseStore, QueueStore, VIDEO_CLIPS_BUCKET } from 'supabase-client';
import { extractLandmarksPython } from 'scripts/pythonExtraction.ts';
import { renderKeyFrameStills } from 'scripts/renderKeyFrameStills.ts';
import { runQueueLoop } from './queueLoop';

const HERE = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(HERE, '..', '..', 'scripts', '.env') });

const EXTRACT_JOBS_QUEUE = 'extract_jobs';
const EVALUATE_JOBS_QUEUE = 'evaluate_jobs';
const VISIBILITY_TIMEOUT_SECONDS = 60; // one native decode pass (~5-10s worst case) plus rendering, comfortably under this - was 120s for the browser harness
const TMP_DIR = path.join(HERE, '..', '..', 'scripts', 'downloads', '_worker_tmp');
const OUTPUT_DIR = path.join(HERE, '..', 'output');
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
  // building storage_path) - extract_poses.py demuxes by real content, not
  // this extension, but the temp filename still needs to be one ffmpeg
  // (this file's own rendering step) and OpenCV can both open correctly.
  const extension = clip.storage_path.split('.').pop() ?? 'mov';
  const tempFilename = `${clipId}.${extension}`;
  const tempPath = path.join(TMP_DIR, tempFilename);
  try {
    const videoBytes = await store.downloadObject(VIDEO_CLIPS_BUCKET, clip.storage_path);
    fs.writeFileSync(tempPath, Buffer.from(videoBytes));

    const landmarksOutPath = path.join(OUTPUT_DIR, `${clipId}.landmarks.json`);
    const { frames } = extractLandmarksPython(tempPath, landmarksOutPath);
    fs.rmSync(landmarksOutPath, { force: true });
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
  // every call, for the reason its own doc comment gives. No browser, no
  // static server, no port to pick - extract_poses.py reads the downloaded
  // file straight off disk.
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
