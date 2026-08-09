/**
 * Streams the recorded clip straight to the signed upload URL api/ minted
 * (POST /v1/attempts).
 *
 * `File.upload()`/`UploadTask` (native streaming upload with real byte
 * progress) does not exist at this SDK version - it was added to
 * expo-file-system in a later release than this project is currently
 * pinned to (SDK 54, downgraded from 57 to match what Expo Go's App Store
 * build supports - see app/package.json's own history). Two things were
 * tried and confirmed broken before landing on the approach below - both
 * left as history here since the failure mode of each looks like it could
 * plausibly be "the right fix" until you actually run it:
 *   1. Passing an expo-file-system `File` instance directly as the fetch
 *      body (it declares `implements Blob`) - silently uploaded ZERO bytes.
 *      RN's fetch only recognizes a real native Blob, not something that
 *      merely implements the TS interface.
 *   2. `new Blob([await file.arrayBuffer()], {type})` - throws outright:
 *      "Creating blobs from 'ArrayBuffer' and 'ArrayBufferView' are not
 *      supported". RN's Blob polyfill doesn't support constructing a Blob
 *      from raw JS data at all, full stop - not a bug in this specific
 *      call, a hard capability gap.
 *
 * What actually works, and is RN's own long-standing documented pattern for
 * this exact problem: `fetch()` a local `file://` URI and take `.blob()`
 * off the Response. RN's fetch has native-level special-case handling for
 * `file://` URIs - the resulting Blob is backed by a native blob reference
 * (registered through RN's blob module), not JS heap data, which is
 * exactly why THIS Blob is one fetch's body-handling actually recognizes
 * where the other two attempts weren't. Side benefit over attempt #2: this
 * never touches JS memory with the file's bytes either, so the "holds the
 * whole clip in memory" regression from attempt #2 doesn't apply here.
 *
 * Still lost, and unrecoverable without the missing native upload API:
 * byte-level progress (fetch has no upload progress event), so `onProgress`
 * only reports "started" and "done".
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
  onProgress?.(0);
  const localBlob = await (await fetch(videoUri)).blob();
  const res = await fetch(uploadUrl, {
    method: 'PUT',
    headers: { 'Content-Type': mimeType },
    body: localBlob,
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Video upload failed (${res.status}): ${body}`);
  }
  onProgress?.(1);
}
