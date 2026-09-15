import { alignAndDiff, type Phase } from 'pipeline';
import { loadSkill, toCoachSkillConfig } from 'skill-registry';
import { generateFeedback, type GenerateFeedbackOptions } from 'coach';
import type { SupabaseStore, QueueStore, AttemptEvaluationRow } from 'supabase-client';

export const EVALUATE_DEADLINE_MS = 90_000;
/** Measured 2026-09-14/15 on the acceptance fixture: 12.8-14.9s typically, but
 * 44.7s and 44.8s during a slow provider window, when the old 45s cap turned
 * hosted coaching into canned fallback text. 70s still leaves the database
 * reads and the completion write inside EVALUATE_DEADLINE_MS. */
const COACH_TIMEOUT_MS = 70_000;
export const EVALUATE_LEASE_SECONDS = 120;
const MAX_DELIVERIES = 3;
export interface EvaluateJob { extractionId: string; clipId: string; skill: string }
export type EvaluateConfig = Pick<GenerateFeedbackOptions, 'apiKey' | 'model' | 'stub' | 'signal'> & { durable?: boolean };
class TerminalJobError extends Error {}

export function derivePriorFlaws(previous: AttemptEvaluationRow | null): string[] | null {
  if (!previous) return null;
  // `headline` replaced `feedback` on 2026-09-10. `?? p.feedback` is what keeps
  // a previous session written before that from silently contributing nothing:
  // this object is cast through `as`, so a missing field is undefined rather
  // than an error, and progressNote would be grounded in nothing at all.
  const phases = previous.coach_output.perPhaseFeedback as Partial<
    Record<Phase, { headline?: string; feedback?: string; priorityJoint: string | null }>
  >;
  const flaws = Object.values(phases)
    .filter((p) => p && p.priorityJoint !== null)
    .map((p) => p!.headline ?? p!.feedback)
    .filter((text): text is string => typeof text === 'string' && text.length > 0);
  return flaws.length ? flaws : null;
}

/** A failed delivery throws: only the durable runner decides when to archive. */
export async function evaluateJob(store: SupabaseStore, job: EvaluateJob, config: EvaluateConfig = {}, allowNewEvaluation = true): Promise<void> {
  const clip = await store.getVideoClipById(job.clipId);
  if (!clip || clip.role !== 'attempt' || clip.skill !== job.skill) throw new TerminalJobError('Job clip/skill mismatch');
  const extraction = await store.getPoseExtractionSummaryById(job.extractionId);
  if (!extraction || extraction.clip_id !== clip.id) throw new TerminalJobError('Job extraction/clip mismatch');
  if (await store.getAttemptEvaluationByExtractionId(extraction.id)) {
    await store.updateProcessingStatus(clip.id, 'complete');
    return;
  }
  if (!allowNewEvaluation) throw new TerminalJobError('Maximum delivery attempts exceeded');
  const band = await store.getReferenceBand(job.skill);
  if (!band) throw new TerminalJobError(`coachWorker: no reference_bands row for skill "${job.skill}"`);
  const skill = toCoachSkillConfig(loadSkill(job.skill));
  const diffs = alignAndDiff(extraction.features, band.metrics);
  const previous = await store.getLatestAttemptEvaluationForSkill(job.skill, clip.user_id);
  const feedback = await generateFeedback({ ...config, timeoutMs: COACH_TIMEOUT_MS, diff: diffs, skill, priorFlaws: derivePriorFlaws(previous) });
  config.signal?.throwIfAborted();
  const complete = config.durable ? store.completeAttemptEvaluation.bind(store) : store.createAttemptEvaluation.bind(store);
  await complete({ poseExtractionId: extraction.id, referenceBandId: band.id, previousEvaluationId: previous?.id ?? null, diffs, coachOutput: feedback, feedbackText: feedback.overallFeedback });
  if (!config.durable) await store.updateProcessingStatus(clip.id, 'complete');
}

/** Legacy direct callers get a recorded terminal outcome; queue deliveries use evaluateJob. */
export async function processEvaluateJob(store: SupabaseStore, job: EvaluateJob, config: EvaluateConfig = {}): Promise<void> {
  try { await evaluateJob(store, job, config); }
  catch (error) {
    console.error('coachWorker failed:', error);
    await store.updateProcessingStatus(job.clipId, 'error', error instanceof Error ? error.message : String(error));
  }
}

/** One leased delivery per invocation; transient failures are retried by the queue. */
export async function runOneEvaluateJob(store: SupabaseStore, queue: QueueStore, config: EvaluateConfig = {}): Promise<'empty' | 'complete' | 'retry' | 'failed'> {
  const message = await queue.read<EvaluateJob>('evaluate_jobs', EVALUATE_LEASE_SECONDS);
  if (!message) return 'empty';
  if (!message.message || !['clipId', 'extractionId', 'skill'].every(key => typeof (message.message as unknown as Record<string, unknown>)[key] === 'string' && (message.message as unknown as Record<string, string>)[key].length > 0)) {
    console.error('Malformed evaluate_jobs message archived', message.msgId);
    await queue.archive('evaluate_jobs', message.msgId);
    return 'failed';
  }
  const signal = config.signal ?? AbortSignal.timeout(EVALUATE_DEADLINE_MS);
  try {
    signal.throwIfAborted();
    await evaluateJob(store, message.message, { ...config, signal, durable: true }, message.readCount <= MAX_DELIVERIES);
  } catch (error) {
    console.error(`evaluate_jobs message ${message.msgId}, delivery ${message.readCount}:`, error);
    if (!(error instanceof TerminalJobError) && message.readCount < MAX_DELIVERIES) return 'retry';
    // A timed-out write may have committed. Reconcile before declaring failure.
    if (await store.getAttemptEvaluationByExtractionId(message.message.extractionId)) {
      await store.updateProcessingStatus(message.message.clipId, 'complete');
      await queue.archive('evaluate_jobs', message.msgId);
      return 'complete';
    }
    await store.updateProcessingStatus(message.message.clipId, 'error', { message: error instanceof Error ? error.message : String(error), readCount: message.readCount });
    await queue.archive('evaluate_jobs', message.msgId);
    return 'failed';
  }
  // Acknowledgment can fail after the database committed. Redelivery must
  // reconcile the saved evaluation, never turn completed work into an error.
  await queue.archive('evaluate_jobs', message.msgId);
  return 'complete';
}
