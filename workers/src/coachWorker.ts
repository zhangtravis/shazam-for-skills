// Consumes evaluate_jobs: loads the extraction created by
// POST /v1/attempts/:id/submit-extraction, re-derives the diff against the
// reference band (cheap and pure - not worth persisting a second time, same
// "re-derive, don't duplicate storage" reasoning as deriveRenderableClip
// elsewhere in this repo), calls the real coach package (falls back
// automatically), and persists the evaluation.
//
// Renders nothing and touches Storage not at all: as of issue #44 the phone
// draws both passes itself and uploads finished PNGs straight to
// `rendered-frames`, so there are no raw stills to download, no race with a
// second reader (ADR 0017, superseded by 0018), and no reason for this
// worker to wait on an upload it no longer depends on.
//
// Run: npm run coach-worker --workspace workers
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { alignAndDiff, type Phase } from 'pipeline';
import { loadSkill, toCoachSkillConfig } from 'skill-registry';
import { generateFeedback, type SkillConfig } from 'coach';
import { SupabaseStore, QueueStore, type AttemptEvaluationRow } from 'supabase-client';
import { runQueueLoop } from './queueLoop';

const HERE = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(HERE, '..', '..', 'scripts', '.env') });

const EVALUATE_JOBS_QUEUE = 'evaluate_jobs';
// DEVELOPMENT ONLY. `COACH_STUB=1 npm run coach-worker --workspace workers`
// serves canned coaching instead of calling Claude, so an attempt can be run
// end to end for free while working on the phone/upload/rendering half of the
// loop. Stored output carries `source: 'stub'` (never 'claude', never
// 'fallback'), and the banner below prints on every job so a stubbed run is
// impossible to mistake for a real one in a terminal scrollback.
const COACH_STUB = process.env.COACH_STUB === '1';
const VISIBILITY_TIMEOUT_SECONDS = 60; // one Claude call, comfortably under this
interface EvaluateJob {
  extractionId: string;
  clipId: string;
  skill: string;
}

/** loadSkill (skill-registry) reads fresh per call and throws its own
 * pointed error for an unknown id - no local cache needed here, and no
 * need to re-check existence before reading it. */
function loadSkillConfig(skill: string): SkillConfig {
  return toCoachSkillConfig(loadSkill(skill));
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
 * try/catch wrapping the whole handler, not any single step inside it:
 * runQueueLoop's own catch only logs and archives the message, it has no
 * idea processing_status exists. Without this, ANY failure here (a missing
 * reference band, a Claude/network error, a database write that throws)
 * would leave video_clips.processing_status stuck on 'analyzing' forever -
 * the app would poll a non-terminal status indefinitely with no error ever
 * surfaced.
 */
export async function processEvaluateJob(store: SupabaseStore, { extractionId, clipId, skill }: EvaluateJob): Promise<void> {
  const extraction = await store.getPoseExtractionById(extractionId);
  if (!extraction) {
    console.error(`coachWorker: pose_extractions ${extractionId} not found - skipping`);
    return;
  }

  try {
    const band = await store.getReferenceBand(skill);
    if (!band) throw new Error(`coachWorker: no reference_bands row for skill "${skill}"`);

    const diffs = alignAndDiff(extraction.features, band.metrics);
    const skillConfig = loadSkillConfig(skill);

    const previous = await store.getLatestAttemptEvaluationForSkill(skill);
    const priorFlaws = derivePriorFlaws(previous);

    const feedback = await generateFeedback({ diff: diffs, skill: skillConfig, priorFlaws, stub: COACH_STUB });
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

    await store.updateProcessingStatus(clipId, 'complete');
  } catch (err) {
    console.error(`coachWorker: extraction ${extractionId} failed:`, err);
    await store.updateProcessingStatus(clipId, 'error', err instanceof Error ? err.message : String(err));
  }
}

async function main() {
  if (COACH_STUB) {
    console.warn('[coach-worker] COACH_STUB=1 - serving CANNED coaching, no Claude call. Stored source will be "stub".');
  }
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
