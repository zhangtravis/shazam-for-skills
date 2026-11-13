import { deleteExportedCopy } from './exportedClips';
import type { PreparedUpload } from './videoUpload';

export interface AttemptCheckpoint {
  videoUri: string;
  skill?: string;
  upload?: PreparedUpload;
  attemptId?: string;
  uploaded: boolean;
  submitted: boolean;
}

export function emptyCheckpoint(videoUri: string): AttemptCheckpoint {
  return { videoUri, uploaded: false, submitted: false };
}

export function attemptCheckpointFor(current: AttemptCheckpoint, videoUri: string): AttemptCheckpoint {
  if (current.videoUri === videoUri) return current;
  // A different clip abandons the old checkpoint, and with it its export.
  releaseCheckpointUpload(current);
  return emptyCheckpoint(videoUri);
}

/** Deletes the checkpoint's exported upload copy, if it has one. The user's
 * original recording is never touched. Call only when the clip can no longer
 * be resumed (retake, or a different clip chosen). */
export function releaseCheckpointUpload(checkpoint: AttemptCheckpoint): void {
  if (checkpoint.upload?.exported) deleteExportedCopy(checkpoint.upload.uri);
  delete checkpoint.upload;
}

export function discardAttempt(checkpoint: AttemptCheckpoint): void {
  delete checkpoint.attemptId;
  checkpoint.uploaded = false;
  checkpoint.submitted = false;
}
