// Consumes evaluate_jobs: loads the extraction mocapWorker.ts just wrote,
// re-derives the diff against the reference band (cheap and pure - not
// worth persisting a second time, same "re-derive, don't duplicate
// storage" reasoning as deriveRenderableClip elsewhere in this repo), calls
// the real coach package (falls back automatically), persists the
// evaluation, and renders the flaw-callout pass onto the stills
// mocapWorker.ts already uploaded a base version of (two-pass rendering,
// docs/PIPELINE.md §11).
//
// Stateless by design: re-downloads the video rather than assuming
// mocapWorker's temp file still exists - the two workers are independently
// scalable processes in the real architecture, not a pipeline with shared
// local state.
//
// Run: npm run coach-worker --workspace workers
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { alignAndDiff, type Phase } from 'pipeline';
import { generateFeedback, type DrillSpec, type SkillConfig } from 'coach';
import { SupabaseStore, QueueStore, VIDEO_CLIPS_BUCKET, type AttemptEvaluationRow } from 'supabase-client';
import { renderKeyFrameStills } from 'scripts/renderKeyFrameStills.ts';
import { runQueueLoop } from './queueLoop';

const HERE = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(HERE, '..', '..', 'scripts', '.env') });

const EVALUATE_JOBS_QUEUE = 'evaluate_jobs';
const VISIBILITY_TIMEOUT_SECONDS = 60; // one Claude call + 4 still re-renders, comfortably under this
const TMP_DIR = path.join(HERE, '..', '..', 'scripts', 'downloads', '_worker_tmp');
const STILLS_WORK_DIR = path.join(HERE, '..', 'output', 'rendered_frames');

interface EvaluateJob {
  extractionId: string;
  clipId: string;
  skill: string;
}

const skillsPath = path.join(HERE, '..', '..', 'content', 'skills.json');
const skillCache = new Map<string, SkillConfig>();
function loadSkillConfig(skill: string): SkillConfig {
  if (!skillCache.has(skill)) {
    const entry = JSON.parse(fs.readFileSync(skillsPath, 'utf8')) as {
      id: string;
      name: string;
      instructions: string[];
      drillCatalog: DrillSpec[];
    };
    skillCache.set(entry.id, { id: entry.id, name: entry.name, instructions: entry.instructions, drills: entry.drillCatalog });
  }
  const config = skillCache.get(skill);
  if (!config) throw new Error(`coachWorker: no content/skills.json entry for skill "${skill}"`);
  return config;
}

/** Same logic as scripts/analyzeAttempt.ts's own derivePriorFlaws - kept as
 * a small duplicate rather than an import, since that file's `main()` runs
 * unconditionally at module scope and must never be imported as a library. */
function derivePriorFlaws(previous: AttemptEvaluationRow | null): string[] | null {
  if (!previous) return null;
  const perPhase = previous.coach_output.perPhaseFeedback as Partial<Record<Phase, { feedback: string; priorityJoint: string | null }>>;
  const flaws = Object.values(perPhase)
    .filter((p): p is { feedback: string; priorityJoint: string } => !!p && p.priorityJoint !== null)
    .map((p) => p.feedback);
  return flaws.length > 0 ? flaws : null;
}

/**
 * Handles one evaluate_jobs message. Exported and dependency-injected
 * (`store`/`queue` passed in rather than read from module scope) so this is
 * unit-testable without a real Supabase project or a real Claude call - see
 * test/coachWorker.test.ts, specifically the regression test for the bug
 * this shape exists to prevent.
 *
 * Everything after the "extraction not found" early-return is ONE
 * try/catch, not just the pass-2-render step's own try/finally:
 * runQueueLoop's own catch only logs and archives the message, it has no
 * idea processing_status exists. Without this, ANY failure here (a missing
 * reference band, a Claude/network error, a download failure) would leave
 * video_clips.processing_status stuck on mocapWorker's 'analyzing' forever -
 * the app would poll a non-terminal status indefinitely with no error ever
 * surfaced. Caught in testing: this file originally only wrapped the pass-2
 * render step, not the whole handler.
 *
 * `mkdirSync(TMP_DIR)` here, not only in `main()` below - see mocapWorker.ts's
 * identical comment on `processExtractJob` for why: this function, not
 * `main()`, is the tested, reusable surface, and nothing guarantees `main()`
 * ran first (a fresh clone) or that `TMP_DIR` still exists even if it did
 * (cleaned mid-run). `recursive: true` makes this a cheap no-op otherwise.
 */
export async function processEvaluateJob(store: SupabaseStore, { extractionId, clipId, skill }: EvaluateJob): Promise<void> {
  fs.mkdirSync(TMP_DIR, { recursive: true });

  const extraction = await store.getPoseExtractionById(extractionId);
  if (!extraction) {
    console.error(`coachWorker: pose_extractions ${extractionId} not found - skipping`);
    return;
  }

  let tempPath: string | null = null;
  try {
    // Pass 2's re-download (see this file's own top comment for why not
    // reused from mocapWorker) needs nothing the Claude call below
    // produces - only clipId, already in hand. Started here, awaited only
    // once rendering actually needs it, so a multi-second Claude call and a
    // multi-second video download overlap instead of adding together. This
    // is a plain Promise, not a `.catch`-swallowed one: a download failure
    // still needs to reach the outer catch below, same as before.
    const downloadPromise = (async () => {
      const clip = await store.getVideoClipById(clipId);
      if (!clip) throw new Error(`coachWorker: video_clips ${clipId} not found`);
      // Extension must match the clip's real container format - see
      // mocapWorker.ts's identical comment for why this can't be assumed.
      const downloadTempPath = path.join(TMP_DIR, `${clipId}.${clip.storage_path.split('.').pop() ?? 'mov'}`);
      const videoBytes = await store.downloadObject(VIDEO_CLIPS_BUCKET, clip.storage_path);
      fs.writeFileSync(downloadTempPath, Buffer.from(videoBytes));
      return { tempPath: downloadTempPath, storagePath: clip.storage_path };
    })();
    // Tracks tempPath as soon as the download finishes, independent of
    // whether the main flow below ever reaches `await downloadPromise` - if
    // generateFeedback throws first, the download can still finish in the
    // background, and without this the `finally` below wouldn't know to
    // clean up the file it wrote. The rejection handler is a deliberate
    // no-op, not a swallow: a real download failure still surfaces through
    // `await downloadPromise` later (or, if that line is never reached
    // because something else already threw, there's nothing to clean up
    // and nothing further to report).
    downloadPromise.then((r) => { tempPath = r.tempPath; }, () => {});

    const band = await store.getReferenceBand(skill);
    if (!band) throw new Error(`coachWorker: no reference_bands row for skill "${skill}"`);

    const diffs = alignAndDiff(extraction.features, band.metrics);
    const skillConfig = loadSkillConfig(skill);

    const previous = await store.getLatestAttemptEvaluationForSkill(skill);
    const priorFlaws = derivePriorFlaws(previous);

    const feedback = await generateFeedback({ diff: diffs, skill: skillConfig, priorFlaws });
    console.log(`  feedback (source=${feedback.source}): ${feedback.overallFeedback}`);

    const evaluation = await store.createAttemptEvaluation({
      poseExtractionId: extractionId,
      referenceBandId: band.id,
      previousEvaluationId: previous?.id ?? null,
      diffs,
      coachOutput: feedback,
      feedbackText: feedback.overallFeedback,
    });
    console.log(`  attempt_evaluations.id=${evaluation.id}`);

    const downloaded = await downloadPromise;
    tempPath = downloaded.tempPath;

    await renderKeyFrameStills({
      store,
      skill,
      extractionId,
      videoPath: tempPath,
      fps: extraction.fps!,
      landmarks: extraction.landmarks,
      phases: extraction.key_frames,
      side: extraction.shooting_side!,
      priorityJointFor: (phase) => feedback.perPhaseFeedback[phase]?.priorityJoint ?? null,
      workDir: STILLS_WORK_DIR,
    });

    await store.updateProcessingStatus(clipId, 'complete');

    // ADR 0014: nothing server-side reads this object again once an attempt
    // is complete - landmarks/stills/coaching text all persisted separately
    // above. The user's own recording lives on-device now (app/lib/
    // localVideoStorage.ts), not permanently mirrored here too. Best-effort
    // and deliberately AFTER marking 'complete', not before: a delete
    // failure must not turn an otherwise-successful attempt into an error,
    // and must not block on retrying something that costs nothing to leave
    // for a future sweep if it fails here.
    try {
      await store.deleteObject(VIDEO_CLIPS_BUCKET, downloaded.storagePath);
      console.log(`  deleted ${VIDEO_CLIPS_BUCKET}/${downloaded.storagePath}`);
    } catch (err) {
      console.warn(`  could not delete ${VIDEO_CLIPS_BUCKET}/${downloaded.storagePath} (non-fatal):`, err);
    }
  } catch (err) {
    console.error(`coachWorker: extraction ${extractionId} failed:`, err);
    await store.updateProcessingStatus(clipId, 'error', err instanceof Error ? err.message : String(err));
  } finally {
    if (tempPath) fs.rmSync(tempPath, { force: true });
  }
}

async function main() {
  // Not mkdirSync(TMP_DIR) here - processEvaluateJob does it itself now, on
  // every call, for the reason its own doc comment gives.
  const store = new SupabaseStore('service');
  const queue = new QueueStore();
  await runQueueLoop<EvaluateJob>(queue, EVALUATE_JOBS_QUEUE, VISIBILITY_TIMEOUT_SECONDS, (job) => processEvaluateJob(store, job));
}

// Only runs when this file is executed directly (`npm run coach-worker`) -
// importing it (test/coachWorker.test.ts does, for processEvaluateJob) must
// NOT have the side effect of opening a real Supabase connection and
// possibly process.exit(1)-ing. Same guard as staticServer.ts's own
// startStaticServer call, same reason.
if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
