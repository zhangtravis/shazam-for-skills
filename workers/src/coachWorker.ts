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

async function main() {
  fs.mkdirSync(TMP_DIR, { recursive: true });
  const store = new SupabaseStore('service');
  const queue = new QueueStore();

  await runQueueLoop<EvaluateJob>(queue, EVALUATE_JOBS_QUEUE, VISIBILITY_TIMEOUT_SECONDS, async ({ extractionId, clipId, skill }) => {
    const extraction = await store.getPoseExtractionById(extractionId);
    if (!extraction) {
      console.error(`coachWorker: pose_extractions ${extractionId} not found - skipping`);
      return;
    }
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

    // Pass 2: re-download (see this file's own top comment for why not
    // reused from mocapWorker), re-render with the real priority-joint pick.
    const tempPath = path.join(TMP_DIR, `${clipId}.mp4`);
    try {
      const clip = await store.getVideoClipById(clipId);
      if (!clip) throw new Error(`coachWorker: video_clips ${clipId} not found`);
      const videoBytes = await store.downloadObject(VIDEO_CLIPS_BUCKET, clip.storage_path);
      fs.writeFileSync(tempPath, Buffer.from(videoBytes));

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
    } finally {
      fs.rmSync(tempPath, { force: true });
    }

    await store.updateProcessingStatus(clipId, 'complete');
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
