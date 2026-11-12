import { analyzeAttempt, quantizeLandmarks, stillSeekMs, type ClipTracks, type LateralityConfig, type Phases, type FrameLandmarks } from 'pipeline';
import { loadSkill } from 'skill-registry';
import type { SupabaseStore, QueueStore, VideoClipRow, PoseExtractionSummary } from 'supabase-client';

const EVALUATE_JOBS_QUEUE = 'evaluate_jobs';

/** The skill has no band to diff against. The attempt is already marked
 * `error` when this is thrown; the caller decides what to answer. */
export class ReferenceBandMissingError extends Error {
  constructor(skill: string) {
    super(`no reference band for skill "${skill}"`);
    this.name = 'ReferenceBandMissingError';
  }
}

export type Submission =
  | { status: 'analyzing'; extraction: PoseExtractionSummary }
  | { status: 'invalid'; validity: unknown };

export interface SubmissionInput {
  store: SupabaseStore;
  queue: QueueStore;
  clip: VideoClipRow;
  skill: string;
  /** Body landmarks plus object tracks, never a whole `ClipTracks`: the
   * on-device path has no video size to put in `VideoMeta`, and inventing one
   * would pass a validator meant to catch bad tracker output (ruling R1).
   * `objects` is stored with the tracks object; analysis reads it once the
   * pipeline takes an `objects` argument (plan Task 10). */
  tracks: Pick<ClipTracks, 'body' | 'objects'>;
  extractionSource: 'ios_ondevice' | 'gpu_server';
  tracksPath: string | null;
  hosted: boolean;
  trackerVersion?: string;
  gpuSeconds?: number;
}

async function storedSubmission(store: SupabaseStore, clipId: string): Promise<Submission> {
  const extraction = await store.getLatestPoseExtractionSummary(clipId);
  if (!extraction) throw new Error('Queued attempt has no extraction');
  return { status: 'analyzing', extraction };
}

/** Where the phone seeks each phase's still: the frame's own timestamp plus
 * half a frame (pipeline `stillSeekMs`). Stored with the phases, because
 * recomputing it later would need every frame's timestamp - the whole
 * landmarks column. */
function phaseSeekMs(frames: FrameLandmarks[], phases: Phases): Record<string, number> {
  return Object.fromEntries(Object.entries(phases).map(([phase, frame]) => [phase, stillSeekMs(frames, frame)]));
}

/**
 * Runs an attempt's body landmarks through the pipeline and stores the
 * outcome: `invalid` with the pipeline's own validity, or an extraction plus
 * a queued coaching job. Shared by `submit-extraction` (landmarks from the
 * phone) and the tracker callback (landmarks from the GPU server) so the two
 * paths cannot disagree until the on-device path is removed.
 *
 * Hosted, the extraction and its coaching job are written by one RPC that
 * locks the attempt, so a repeated call returns the stored extraction instead
 * of a second row; a failure write that finds the attempt already queued
 * returns that stored submission too. Server tracking is hosted-only: the
 * local server's insert, status write and enqueue are three separate calls
 * that a duplicate callback could interleave.
 */
export async function analyzeAndPersistAttempt(input: SubmissionInput): Promise<Submission> {
  const { store, queue, clip, skill, tracks, extractionSource, tracksPath, hosted, trackerVersion, gpuSeconds } = input;
  if (extractionSource === 'gpu_server' && !hosted) {
    throw new Error('Server tracking requires atomic owner-scoped persistence');
  }
  // Analyze exactly what gets stored (the store quantizes too).
  const landmarks = quantizeLandmarks(tracks.body);
  if (!hosted) await store.updateProcessingStatus(clip.id, 'processing');

  const band = await store.getReferenceBand(skill);
  if (!band) {
    const failure = `no reference_bands row for skill "${skill}"`;
    if (hosted) {
      if (!await store.updateSubmissionFailure(clip.id, 'error', failure)) return storedSubmission(store, clip.id);
    } else await store.updateProcessingStatus(clip.id, 'error', failure);
    throw new ReferenceBandMissingError(skill);
  }

  const definition = loadSkill(skill);
  const result = analyzeAttempt(landmarks, band.metrics, definition.laterality as LateralityConfig, definition);
  if (!result.valid) {
    if (hosted) {
      if (!await store.updateSubmissionFailure(clip.id, 'invalid', result.validity)) return storedSubmission(store, clip.id);
    } else await store.updateProcessingStatus(clip.id, 'invalid', result.validity);
    return { status: 'invalid', validity: result.validity };
  }

  const persist = hosted ? store.submitExtractionAndEnqueue.bind(store) : store.createPoseExtraction.bind(store);
  const extraction = await persist({
    clipId: clip.id,
    fps: result.fps,
    canonicalYawDegrees: result.canonicalYawDegrees,
    shootingSide: result.side,
    keyFrames: result.phases,
    features: result.metrics,
    landmarks,
    extractionSource,
    tracksPath: tracksPath ?? undefined,
    phaseSeekMs: phaseSeekMs(landmarks, result.phases),
    trackerVersion,
    gpuSeconds,
  });
  if (!hosted) {
    await store.updateProcessingStatus(clip.id, 'analyzing');
    await queue.send(EVALUATE_JOBS_QUEUE, { extractionId: extraction.id, clipId: clip.id, skill });
  }
  return { status: 'analyzing', extraction };
}
