import { File, UploadType } from 'expo-file-system';

/**
 * Streams a recorded or picked clip to the signed upload URL api/ minted
 * (POST /v1/attempts). The single upload code path for both sources -
 * `app/app/index.tsx`'s `uploadAndProcess` calls this one function
 * regardless of whether `videoUri` came from the camera or the library
 * picker, and it always has, so there is nothing to unify there. What
 * varies by source is upstream of this file: `CameraView`'s own
 * `videoQuality="720p"` caps a fresh recording, and `ImagePicker`'s
 * `videoExportPreset: H264_1280x720` caps a picked clip to match - see
 * index.tsx's own comments at each call site. Kept as two one-line options
 * on their respective platform APIs, not a shared helper: there is no
 * single "compress a video" operation to factor out between "cap quality
 * while the camera is actively encoding" and "transcode an already-picked
 * file" - they're different operations on different APIs, and each is a
 * single line, not logic worth its own module.
 *
 * `File.upload()` - native streaming upload straight from disk, with real
 * byte progress - not a hand-rolled fetch/XHR + Blob. This is the ORIGINAL
 * approach this file used (see git history), and the right one: reading a
 * clip into a Blob first (whichever way) either fails outright or hits a
 * real reliability ceiling for larger files - confirmed directly across
 * three attempts before landing back here:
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
 * function is what the app now needs an EAS development build for.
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
