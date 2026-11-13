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
  return current.videoUri === videoUri ? current : emptyCheckpoint(videoUri);
}

export function discardAttempt(checkpoint: AttemptCheckpoint): void {
  delete checkpoint.attemptId;
  checkpoint.uploaded = false;
  checkpoint.submitted = false;
}
