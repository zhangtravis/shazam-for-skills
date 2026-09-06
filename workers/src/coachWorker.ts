// Consumes evaluate_jobs: loads the extraction created by
// POST /v1/attempts/:id/submit-extraction, re-derives the diff against the
// reference band (cheap and pure - not worth persisting a second time, same
// "re-derive, don't duplicate storage" reasoning as deriveRenderableClip
// elsewhere in this repo), calls the real coach package (falls back
// automatically), persists the evaluation, and renders the flaw-callout
// pass onto the stills mocapWorker.ts already uploaded a base version of
// (two-pass rendering, docs/PIPELINE.md §11).
//
// Stateless by design: re-downloads the raw per-phase stills from
// attempt-stills rather than assuming mocapWorker's temp files still exist -
// the two workers are independently scalable processes, not a pipeline with
// shared local state. Never touches a video - ADR 0015 means one never
// reaches Supabase for an attempt in the first place.
//
// Run: npm run coach-worker --workspace workers
import path from 'node:path';
import fs from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { alignAndDiff, type Phase } from 'pipeline';
import { loadSkill, toCoachSkillConfig } from 'skill-registry';
import { generateFeedback, type SkillConfig } from 'coach';
import { SupabaseStore, QueueStore, ATTEMPT_STILLS_BUCKET, attemptStillPath, type AttemptEvaluationRow } from 'supabase-client';
import { renderKeyFrameStills } from 'scripts/renderKeyFrameStills.ts';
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
const VISIBILITY_TIMEOUT_SECONDS = 60; // one Claude call + 4 still re-renders, comfortably under this
const TMP_DIR = path.join(HERE, '..', '..', 'scripts', 'downloads', '_worker_tmp');
const STILLS_WORK_DIR = path.join(HERE, '..', 'output', 'rendered_frames');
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

/** Same per-phase tolerance as mocapWorker.ts's identical helper - a
 * missing/failed phase is skipped, not fatal - and the same rule for
 * `phaseNames`: it comes from the extraction's own `key_frames` keys, never
 * a hardcoded list.
 *
 * Unlike mocapWorker's, this one RETRIES. evaluate_jobs is enqueued by POST
 * /v1/attempts/:id/submit-extraction, which hands the app its upload URLs in
 * the same response - so when this worker picks a job up, the phone has not
 * started uploading and the first attempt at every phase is a guaranteed
 * 404. mocapWorker needs no such wait: its render_stills_jobs message is
 * only enqueued by POST /submit, which the app calls after all its PUTs
 * resolve. Confirmed in production (clip 0163728f, 2026-09-05): evaluate
 * enqueued at 01:10:37.7, stills finished uploading by 01:10:39.9 - so
 * every pass-2 callout render this worker has ever done ran on zero stills.
 *
 * Giving up after `waitMs` degrades to what already happens for a phase with
 * no still - it is skipped - rather than failing the attempt. */
export interface RawStillWait {
  /** How long to keep waiting for a still that is not in Storage yet. */
  waitMs?: number;
  pollMs?: number;
}
const RAW_STILL_WAIT_MS = 30_000; // comfortably past a slow phone's 4 small PUTs, well inside VISIBILITY_TIMEOUT_SECONDS
const RAW_STILL_POLL_MS = 1_000;

export async function downloadRawStills(
  store: SupabaseStore,
  skill: string,
  clipId: string,
  phaseNames: Phase[],
  { waitMs = RAW_STILL_WAIT_MS, pollMs = RAW_STILL_POLL_MS }: RawStillWait = {},
): Promise<Partial<Record<Phase, string>>> {
  const paths: Partial<Record<Phase, string>> = {};
  const deadline = Date.now() + waitMs;
  await Promise.all(
    phaseNames.map(async (phase) => {
      let lastError: unknown;
      while (true) {
        try {
          const bytes = await store.downloadObject(ATTEMPT_STILLS_BUCKET, attemptStillPath(skill, clipId, phase));
          const localPath = path.join(TMP_DIR, `${clipId}_${phase}_pass2.jpg`);
          fs.writeFileSync(localPath, Buffer.from(bytes));
          paths[phase] = localPath;
          return;
        } catch (err) {
          lastError = err;
          if (Date.now() >= deadline) break;
          await sleep(pollMs);
        }
      }
      console.warn(`coachWorker: no raw still for ${phase} (clip ${clipId}) after waiting ${waitMs}ms - skipping that phase:`, lastError);
    }),
  );
  return paths;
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

  // The phases DETECTION actually resolved - deliberately not the skill's
  // declared phaseOrder, and never a hardcoded list. The app uploaded one
  // raw still per phase in here, and these are the only objects there are
  // to download and, later, to clean up.
  const phaseNames = Object.keys(extraction.key_frames);

  let stillPaths: Partial<Record<Phase, string>> = {};
  try {
    // Pass 2's re-download (see this file's own top comment for why not
    // reused from mocapWorker) needs nothing the Claude call below produces -
    // only clipId/skill, already in hand. Started here, awaited only once
    // rendering actually needs it, so the Claude call and these small
    // downloads overlap instead of adding together. A plain Promise, not a
    // `.catch`-swallowed one: a download failure still needs to reach the
    // outer catch below.
    const downloadPromise = downloadRawStills(store, skill, clipId, phaseNames);
    // Tracks stillPaths as soon as the download finishes, independent of
    // whether the main flow below ever reaches `await downloadPromise` - if
    // generateFeedback throws first, the download can still finish in the
    // background, and without this the `finally` below wouldn't know which
    // files to clean up.
    downloadPromise.then((paths) => { stillPaths = paths; }, () => {});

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

    stillPaths = await downloadPromise;

    await renderKeyFrameStills({
      store,
      skill,
      extractionId,
      source: { kind: 'perPhase', stillPaths },
      landmarks: extraction.landmarks,
      phases: extraction.key_frames,
      side: extraction.shooting_side!,
      priorityJointFor: (phase) => feedback.perPhaseFeedback[phase]?.priorityJoint ?? null,
      workDir: STILLS_WORK_DIR,
    });

    await store.updateProcessingStatus(clipId, 'complete');

    // This worker used to delete the raw stills here, in ADR 0014's spirit.
    // It cannot: mocapWorker reads the same objects from its own queue, and
    // neither worker can see whether the other has run yet. In production
    // (clip 0163728f, 2026-09-05) this worker finished 2s before mocapWorker
    // started and deleted its input, leaving the attempt with no stills at
    // all - the faster this worker is, the more reliably it broke the other
    // one. Cleanup now belongs to a sweep that runs when neither worker can
    // still be mid-attempt: issue #43, ADR 0017.
  } catch (err) {
    console.error(`coachWorker: extraction ${extractionId} failed:`, err);
    await store.updateProcessingStatus(clipId, 'error', err instanceof Error ? err.message : String(err));
  } finally {
    // pipeline's `Phase` is now `string` (skill-registry refactor, #11), so
    // `Partial<Record<Phase, string>>` is an index signature and
    // Object.values() types its elements `string | undefined` even though
    // this map is only ever built from `phaseNames`'s own keys - filter
    // rather than assert, so a real future gap fails loudly instead of
    // being cast away.
    for (const p of Object.values(stillPaths)) {
      if (p !== undefined) fs.rmSync(p, { force: true });
    }
  }
}

async function main() {
  if (COACH_STUB) {
    console.warn('[coach-worker] COACH_STUB=1 - serving CANNED coaching, no Claude call. Stored source will be "stub".');
  }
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
