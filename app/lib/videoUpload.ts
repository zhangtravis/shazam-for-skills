import { File } from 'expo-file-system';
import PoseExtractor from '../modules/pose-extractor/src/PoseExtractorModule';
import { getVideoUploadUrl } from './api';
import { appUpdateRequiredError } from './appUpdateRequired';
import { extensionOf } from './attemptPaths';
import { uploadFile } from './upload';
import { MissingUploadedVideoError } from './processingError';

export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
export const EXPORT_THRESHOLD_BYTES = 45 * 1024 * 1024;
export const MAX_LONG_EDGE_PX = 1920;
export const CLIP_TOO_LONG_MESSAGE = 'This clip is too long to upload. Trim it to your attempt, then try again.';
export interface PreparedUpload {
  uri: string;
  mimeType: string;
  bytes: number;
  exported: boolean;
  durationMs: number;
}

export function clipTooLongMessage(error: unknown): string | null {
  return error instanceof Error && error.name === 'ClipTooLong' ? CLIP_TOO_LONG_MESSAGE : null;
}

export function needsExport(input: { bytes: number; widthPx: number; heightPx: number }): boolean {
  return input.bytes > EXPORT_THRESHOLD_BYTES || Math.max(input.widthPx, input.heightPx) > MAX_LONG_EDGE_PX;
}

function mimeType(uri: string): string {
  return extensionOf(uri).toLowerCase() === 'mov' ? 'video/quicktime' : 'video/mp4';
}

export async function prepareUpload(videoUri: string): Promise<PreparedUpload> {
  if (typeof PoseExtractor.probeVideo !== 'function' || typeof PoseExtractor.exportForUpload !== 'function') {
    throw appUpdateRequiredError(['native video preparation']);
  }
  const original = new File(videoUri);
  if (!original.exists || original.size <= 0) throw new Error('The local video is missing or empty.');
  const meta = await PoseExtractor.probeVideo(videoUri);
  if (![meta.widthPx, meta.heightPx, meta.durationMs].every((value) => Number.isFinite(value) && value > 0)) {
    throw new Error('The video has no usable dimensions or duration.');
  }
  const exported = needsExport({ bytes: original.size, ...meta });
  const uri = exported ? await PoseExtractor.exportForUpload(videoUri, MAX_LONG_EDGE_PX) : videoUri;
  const file = new File(uri);
  if (!file.exists || file.size <= 0) throw new Error('Video preparation produced no usable file.');
  if (file.size > MAX_UPLOAD_BYTES) {
    if (exported) file.delete();
    const error = new Error(CLIP_TOO_LONG_MESSAGE);
    error.name = 'ClipTooLong';
    throw error;
  }
  const durationMs = exported ? (await PoseExtractor.probeVideo(uri)).durationMs : meta.durationMs;
  if (!Number.isFinite(durationMs) || durationMs <= 0) throw new Error('The prepared video has no usable duration.');
  return { uri, mimeType: mimeType(uri), bytes: file.size, exported, durationMs };
}

export async function ensurePreparedUpload(videoUri: string, prepared?: PreparedUpload, preserveUploadedFile = false): Promise<PreparedUpload> {
  if (prepared && new File(prepared.uri).exists && new File(prepared.uri).size > 0) return prepared;
  if (prepared && preserveUploadedFile) throw new MissingUploadedVideoError();
  return prepareUpload(videoUri);
}

export async function uploadAttemptVideo(attemptId: string, videoUri: string, onProgress: (fraction: number) => void): Promise<void> {
  const { uploadUrl } = await getVideoUploadUrl(attemptId);
  await uploadFile(videoUri, uploadUrl, mimeType(videoUri), onProgress);
}
