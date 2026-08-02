import { File, UploadType } from 'expo-file-system';

/**
 * Streams the recorded clip straight to the signed upload URL api/ minted
 * (POST /v1/attempts). Deliberately `File.upload()`, not a plain
 * fetch(PUT, {body: blob}): a fetch body wants the whole clip resident in
 * the JS heap first, and a 20s 720p clip is tens of megabytes. `upload()`
 * streams from disk natively and reports real byte progress - the same
 * reasoning the old app's uploadAttempt.ts already worked out, ported
 * here against a signed URL instead of a direct-to-Supabase POST.
 *
 * `mimeType` must match the file's REAL container format (see
 * app/lib/attemptPaths.ts's `mimeTypeFor` - expo-camera writes .mov on
 * iOS), not be assumed - a mismatched Content-Type can make the video
 * fail to decode later even though the upload itself "succeeds".
 *
 * No Authorization header needed - the signed URL's token IS the
 * authorization, embedded in the URL api/ returned.
 */
export async function uploadVideo(videoUri: string, uploadUrl: string, mimeType: string, onProgress?: (fraction: number) => void): Promise<void> {
  const file = new File(videoUri);
  const result = await file.upload(uploadUrl, {
    httpMethod: 'PUT',
    uploadType: UploadType.BINARY_CONTENT,
    mimeType,
    onProgress: ({ bytesSent, totalBytes }) => {
      if (totalBytes > 0) onProgress?.(bytesSent / totalBytes);
    },
  });

  // upload() only rejects on an unreadable file or a dead connection - an
  // HTTP error still *resolves*, so this status check is the real error gate.
  if (result.status >= 300) {
    throw new Error(`Video upload failed (${result.status}): ${result.body}`);
  }
}
