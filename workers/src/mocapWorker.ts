// Repurposed under docs/decisions/0015-on-device-ios-extraction.md: pose
// extraction for attempts now happens ON-DEVICE (app/modules/pose-extractor)
// and is submitted directly via POST /v1/attempts/:id/submit-extraction,
// which persists pose_extractions and enqueues evaluate_jobs itself - there
// is no extraction step left in this worker at all, no Python, no
// analyzeAttempt call.
//
// This worker now consumes render_stills_jobs: once the attempt's video
// finishes uploading (api/'s POST /v1/attempts/:id/submit enqueues this),
// download it and render the BASE skeleton stills (no flaw callout - that
// needs coach output, which coachWorker.ts adds in its own pass 2) from the
// pose_extractions row that already exists by the time this runs. Fully
// decoupled from coaching: evaluate_jobs/coachWorker.ts never wait on this,
// since on-device extraction already gave them everything they need before
// the video upload even necessarily finished. A stills-render failure here
// is logged but does NOT flip the attempt's processing_status - coachWorker's
// 'analyzing' -> 'complete' transition is the authoritative one now; a
// missing still degrades to the app's existing "Not detected" fallback
// (AttemptComparisonCard's `Still` component already handles this), not a
// failed attempt.
//
// Run: npm run mocap-worker --workspace workers
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { SupabaseStore, QueueStore, VIDEO_CLIPS_BUCKET } from 'supabase-client';
import { renderKeyFrameStills } from 'scripts/renderKeyFrameStills.ts';
import { runQueueLoop } from './queueLoop';

const HERE = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(HERE, '..', '..', 'scripts', '.env') });

const RENDER_STILLS_JOBS_QUEUE = 'render_stills_jobs';
const VISIBILITY_TIMEOUT_SECONDS = 60; // a video download + 4 concurrent still renders, comfortably under this
const TMP_DIR = path.join(HERE, '..', '..', 'scripts', 'downloads', '_worker_tmp');
const STILLS_WORK_DIR = path.join(HERE, '..', 'output', 'rendered_frames');

interface RenderStillsJob {
  clipId: string;
  skill: string;
}

export interface RenderStillsJobDeps {
  store: SupabaseStore;
}

/**
 * Handles one render_stills_jobs message. Exported and dependency-injected
 * so this is unit-testable without a real Supabase project - see
 * test/mocapWorker.test.ts. `mkdirSync(TMP_DIR)` here, not only in `main()`
 * below - same reasoning this file's previous version already documented:
 * this function, not `main()`, is the tested, reusable surface, and nothing
 * guarantees `main()` ran first or that `TMP_DIR` still exists even if it
 * did. `recursive: true` makes this a cheap no-op otherwise.
 */
export async function processRenderStillsJob({ store }: RenderStillsJobDeps, { clipId, skill }: RenderStillsJob): Promise<void> {
  fs.mkdirSync(TMP_DIR, { recursive: true });

  const clip = await store.getVideoClipById(clipId);
  if (!clip) {
    console.error(`mocapWorker: video_clips ${clipId} not found - skipping`);
    return;
  }

  const extraction = await store.getLatestPoseExtraction(clipId);
  if (!extraction) {
    // Should not normally happen - POST /v1/attempts/:id/submit-extraction
    // persists this before the app ever calls the video-upload-complete
    // /submit route that enqueues this job. Logged, not fatal: an attempt
    // stuck without stills is a visible, recoverable gap (the app's own
    // "Not detected" fallback), not a reason to touch processing_status,
    // which coachWorker owns.
    console.warn(`mocapWorker: no pose_extractions row yet for clip ${clipId} - skipping stills render (attempt may still be mid-submission)`);
    return;
  }

  const extension = clip.storage_path.split('.').pop() ?? 'mov';
  const tempPath = path.join(TMP_DIR, `${clipId}.${extension}`);
  try {
    const videoBytes = await store.downloadObject(VIDEO_CLIPS_BUCKET, clip.storage_path);
    fs.writeFileSync(tempPath, Buffer.from(videoBytes));

    // Base pass only - no priorityJointFor, matching renderKeyFrameStills'
    // own two-pass contract (docs/PIPELINE.md §11). coachWorker does pass 2
    // once coaching feedback exists, independently of this job.
    await renderKeyFrameStills({
      store,
      skill,
      extractionId: extraction.id,
      videoPath: tempPath,
      fps: extraction.fps!,
      landmarks: extraction.landmarks,
      phases: extraction.key_frames,
      side: extraction.shooting_side!,
      workDir: STILLS_WORK_DIR,
    });
    console.log(`  base stills rendered for pose_extractions.id=${extraction.id}`);
  } catch (err) {
    console.error(`mocapWorker: stills render failed for clip ${clipId} (non-fatal - attempt's own status is unaffected):`, err);
  } finally {
    fs.rmSync(tempPath, { force: true });
  }
}

async function main() {
  const store = new SupabaseStore('service');
  const queue = new QueueStore();

  await runQueueLoop<RenderStillsJob>(queue, RENDER_STILLS_JOBS_QUEUE, VISIBILITY_TIMEOUT_SECONDS, (job) => processRenderStillsJob({ store }, job));
}

// Only runs when this file is executed directly (`npm run mocap-worker`) -
// importing it (test/mocapWorker.test.ts does, for processRenderStillsJob)
// must NOT have the side effect of opening a real Supabase connection and
// possibly process.exit(1)-ing.
if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
