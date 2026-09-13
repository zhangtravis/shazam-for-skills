import { File, UploadType } from 'expo-file-system';
import { withRetry } from './api';

/**
 * Streams one local file to a signed upload URL api/ minted. As of ADR 0015
 * this uploads the app's 4 small on-device-extracted stills (POST
 * .../submit-extraction's `stillUploadUrls`), not the attempt video itself -
 * the video stays on-device and this function never sees it anymore. Kept
 * generic (any local file, any mime type) rather than stills-specific,
 * since the upload mechanics below don't care what the bytes are.
 *
 * `File.upload()` - native streaming upload straight from disk, with real
 * byte progress - not a hand-rolled fetch/XHR + Blob. This is the ORIGINAL
 * approach this file used for video uploads (see git history), the
 * hard-won result of three failed attempts at the smaller stills this
 * function handles now would likely have worked too, but there's no reason
 * to re-litigate a solved problem:
 *   1. Passing an expo-file-system `File` instance directly as a fetch
 *      body (it declares `implements Blob`) - silently uploaded ZERO
 *      bytes. RN's fetch only recognizes a real native Blob.
 *   2. `new Blob([await file.arrayBuffer()], {type})` - throws outright,
 *      RN's Blob polyfill doesn't support constructing one from raw JS
 *      data at all. (A raw ArrayBuffer body was considered as a fourth
 *      option and rejected without trying it: RN's own
 *      convertRequestBody.js synchronously base64-encodes an ArrayBuffer
 *      body on the JS thread before sending - worse for a large file, not
 *      better.)
 *   3. `fetch(file://uri).blob()` then sending that real Blob via `fetch`
 *      or raw `XMLHttpRequest` - worked for at least one clip, then failed
 *      the same way ("Network request timed out") for both a large picked
 *      clip AND a normal 720p recording, with no visibility into why.
 * `File.upload()`/`UploadTask` only exists in `expo-file-system` from a
 * later SDK than 54 - the version this project was pinned to purely so
 * plain Expo Go's App Store build could run it (see SESSION-NOTES.md).
 * That's the actual reason attempts 1-3 above ever had to happen: this
 * function is what the app needs an EAS development build for.
 *
 * `mimeType` must match the file's real format, not be assumed - a
 * mismatched Content-Type can make the upload fail to decode later even
 * though the upload itself "succeeds".
 *
 * No Authorization header needed - the signed URL's token IS the
 * authorization, embedded in the URL api/ returned.
 *
 * Retries on a dead connection or a 5xx from Storage (`withRetry`, shared
 * with `api.ts` so the two don't drift onto different policies) - the same
 * transient blip a phone on a real network hits constantly. NOT retried: a
 * 4xx. A signed upload URL is single-use and time-limited, so a 403/404
 * there means this exact URL is no longer good - retrying the same URL
 * fails the same way every time, and the fix is a fresh one from api/, not
 * another attempt at this one. `onProgress` resets to 0 on each attempt
 * rather than accumulating, since a retry restarts the PUT from byte zero.
 */
export async function uploadFile(localUri: string, uploadUrl: string, mimeType: string, onProgress?: (fraction: number) => void): Promise<void> {
  await withRetry(async () => {
    const file = new File(localUri);
    let result;
    try {
      result = await file.upload(uploadUrl, {
        httpMethod: 'PUT',
        uploadType: UploadType.BINARY_CONTENT,
        mimeType,
        onProgress: ({ bytesSent, totalBytes }) => {
          if (totalBytes > 0) onProgress?.(bytesSent / totalBytes);
        },
      });
    } catch (err) {
      // upload() throwing at all means it never got a response - a dead
      // connection, not a file this device can't read (that would already
      // have failed on every earlier phase-still read this same file
      // survived) - so this is the "try again" case, not the "give up" one.
      throw Object.assign(new Error(String(err instanceof Error ? err.message : err)), { retryable: true });
    }
    // upload() only rejects on a dead connection - an HTTP error still
    // *resolves*, so this status check is the real error gate.
    if (result.status >= 300) {
      throw Object.assign(new Error(`Upload failed (${result.status}): ${result.body}`), { retryable: result.status >= 500 });
    }
  });
}
