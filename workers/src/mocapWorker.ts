// Repurposed under docs/decisions/0015-on-device-ios-extraction.md: pose
// extraction for attempts now happens ON-DEVICE (app/modules/pose-extractor)
// and is submitted directly via POST /v1/attempts/:id/submit-extraction,
// which persists pose_extractions and enqueues evaluate_jobs itself - there
// is no extraction step left in this worker at all, no Python, no
// analyzeAttempt call.
//
// This worker now consumes render_stills_jobs: once the app has uploaded
// its on-device-extracted per-phase stills (api/'s POST
// /v1/attempts/:id/submit enqueues this), download those small JPEGs -
// never the full video, which never reaches Supabase at all now - and
// render the BASE skeleton stills (no flaw callout - that needs coach
// output, which coachWorker.ts adds in its own pass 2) from the
// pose_extractions row that already exists by the time this runs. Fully
// decoupled from coaching: evaluate_jobs/coachWorker.ts never wait on this,
// since on-device extraction already gave them everything they need before
// the stills upload even necessarily finished. A stills-render failure here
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
import type { Phase } from 'pipeline';
import { SupabaseStore, QueueStore, ATTEMPT_STILLS_BUCKET, attemptStillPath } from 'supabase-client';
import { renderKeyFrameStills } from 'scripts/renderKeyFrameStills.ts';
import { runQueueLoop } from './queueLoop';

const HERE = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(HERE, '..', '..', 'scripts', '.env') });

const RENDER_STILLS_JOBS_QUEUE = 'render_stills_jobs';
const VISIBILITY_TIMEOUT_SECONDS = 60; // 4 small still downloads + 4 concurrent renders, comfortably under this
const TMP_DIR = path.join(HERE, '..', '..', 'scripts', 'downloads', '_worker_tmp');
const STILLS_WORK_DIR = path.join(HERE, '..', 'output', 'rendered_frames');
interface RenderStillsJob {
  clipId: string;
  skill: string;
}

export interface RenderStillsJobDeps {
  store: SupabaseStore;
}

/** Downloads whichever of this clip's per-phase raw stills exist, to local
 * temp files. A missing/failed phase is skipped, not fatal - same per-phase
 * tolerance `renderKeyFrameStills` already has for a bad frame.
 *
 * `phaseNames` comes from the extraction's own `key_frames` keys, never a
 * hardcoded list: the app uploaded one still per phase IT resolved, so any
 * other list produces a 404 per phase and an attempt with no stills at all. */
async function downloadRawStills(store: SupabaseStore, skill: string, clipId: string, phaseNames: Phase[]): Promise<Partial<Record<Phase, string>>> {
  const paths: Partial<Record<Phase, string>> = {};
  await Promise.all(
    phaseNames.map(async (phase) => {
      try {
        const bytes = await store.downloadObject(ATTEMPT_STILLS_BUCKET, attemptStillPath(skill, clipId, phase));
        const localPath = path.join(TMP_DIR, `${clipId}_${phase}.jpg`);
        fs.writeFileSync(localPath, Buffer.from(bytes));
        paths[phase] = localPath;
      } catch (err) {
        console.warn(`mocapWorker: no raw still for ${phase} (clip ${clipId}) - skipping that phase:`, err);
      }
    }),
  );
  return paths;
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
    // persists this before the app ever calls the stills-upload-complete
    // /submit route that enqueues this job. Logged, not fatal: an attempt
    // stuck without stills is a visible, recoverable gap (the app's own
    // "Not detected" fallback), not a reason to touch processing_status,
    // which coachWorker owns.
    console.warn(`mocapWorker: no pose_extractions row yet for clip ${clipId} - skipping stills render (attempt may still be mid-submission)`);
    return;
  }

  const stillPaths = await downloadRawStills(store, skill, clipId, Object.keys(extraction.key_frames));
  try {
    await renderKeyFrameStills({
      store,
      skill,
      extractionId: extraction.id,
      source: { kind: 'perPhase', stillPaths },
      landmarks: extraction.landmarks,
      phases: extraction.key_frames,
      side: extraction.shooting_side!,
      workDir: STILLS_WORK_DIR,
    });
    console.log(`  base stills rendered for pose_extractions.id=${extraction.id}`);
  } catch (err) {
    console.error(`mocapWorker: stills render failed for clip ${clipId} (non-fatal - attempt's own status is unaffected):`, err);
  } finally {
    // pipeline's `Phase` is now `string` (skill-registry refactor, #11), so
    // `Partial<Record<Phase, string>>` is an index signature and
    // Object.values() types its elements `string | undefined` even though
    // this map is only ever built from downloadRawStills's own literal keys -
    // filter rather than assert, so a real future gap fails loudly instead
    // of being cast away.
    for (const p of Object.values(stillPaths)) {
      if (p !== undefined) fs.rmSync(p, { force: true });
    }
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
