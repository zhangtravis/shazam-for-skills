import { createAttempt, getAttempt, submitVideo, type AttemptView } from './api';
import { discardAttempt, type AttemptCheckpoint } from './attemptCheckpoint';
import { extensionOf } from './attemptPaths';
import { uploadAttemptVideo, type PreparedUpload } from './videoUpload';

export const TRACKING_POLL_INTERVAL_MS = 2_000;
// The API timeout is ten minutes and the tracker can run for fifteen.
// Allow the outstanding job to finish before offering a fresh attempt.
export const TIMED_OUT_GRACE_MS = 6 * 60_000;
export const MAX_TRACKING_WAIT_MS = 20 * 60_000;
export const TRACKING_FAILED_MESSAGE = 'Tracking failed. Try again, or record a fresh clip.';
export const TRACKING_TIMED_OUT_MESSAGE = 'Tracking took too long. Try again, or record a fresh clip.';
export type TrackingStage = 'uploading' | 'tracking';
type TrackingResult = { kind: 'tracked'; attempt: AttemptView } | { kind: 'invalid' | 'failed'; message: string };
interface Options {
  checkpoint: AttemptCheckpoint;
  skill: string;
  upload: PreparedUpload;
  onStage: (stage: TrackingStage) => void;
  onUploadProgress: (fraction: number) => void;
  /** Each poll while tracking: how far the tracker has got, 0 to 1, or null
   * before its first report (the GPU is still starting). */
  onTrackingProgress?: (fraction: number | null) => void;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

async function pollTracking(id: string, options: Options): Promise<TrackingResult> {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const started = now();
  let timedOutAt: number | undefined;
  while (now() - started < MAX_TRACKING_WAIT_MS) {
    const attempt = await getAttempt(id);
    const error = attempt.error as { reason?: string; message?: string } | null;
    if (attempt.status === 'invalid') return { kind: 'invalid', message: error?.message || 'Please record your full movement and try again.' };
    if (attempt.status === 'error') {
      if (error?.reason !== 'tracking_timed_out') return { kind: 'failed', message: TRACKING_FAILED_MESSAGE };
      timedOutAt ??= now();
      if (now() - timedOutAt >= TIMED_OUT_GRACE_MS) break;
    } else if (attempt.status === 'analyzing' || attempt.status === 'complete') {
      return { kind: 'tracked', attempt };
    } else if (attempt.status !== 'tracking' && attempt.status !== 'pending' && attempt.status !== 'processing') {
      throw new Error(`Unexpected tracking status: ${attempt.status}`);
    } else {
      options.onTrackingProgress?.(attempt.trackingProgress?.fraction ?? null);
    }
    await sleep(TRACKING_POLL_INTERVAL_MS);
  }
  return { kind: 'failed', message: TRACKING_TIMED_OUT_MESSAGE };
}

export async function trackAttempt(options: Options): Promise<TrackingResult> {
  const { checkpoint, skill, upload, onStage, onUploadProgress } = options;
  try {
    checkpoint.attemptId ??= (await createAttempt(skill, extensionOf(upload.uri))).attemptId;
    const id = checkpoint.attemptId;
    if (!checkpoint.uploaded) {
      onStage('uploading');
      await uploadAttemptVideo(id, upload.uri, onUploadProgress);
      checkpoint.uploaded = true;
    }
    onStage('tracking');
    options.onTrackingProgress?.(null);
    if (!checkpoint.submitted) {
      await submitVideo(id, skill);
      checkpoint.submitted = true;
    }
    const result = await pollTracking(id, options);
    if (result.kind !== 'tracked') discardAttempt(checkpoint);
    return result;
  } catch (error) {
    const status = (error as { httpStatus?: number })?.httpStatus;
    // 404/409: the attempt is gone or no longer pending. 502: the tracker
    // refused the job, so the server already marked this attempt
    // error/tracking_submit_failed (R20: never re-tracked under the same id).
    // Network errors are not here on purpose: a lost reply is handled
    // idempotently server-side, so the same attempt is retried.
    if (status === 404 || status === 409 || status === 502) discardAttempt(checkpoint);
    throw error;
  }
}
