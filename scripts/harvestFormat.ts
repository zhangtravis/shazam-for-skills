// The yt-dlp format selector used by harvestYoutubeClips.ts, kept in its own module for one
// reason: harvestYoutubeClips.ts runs main() at import time, so a test cannot import it without
// downloading something. Sharing the literal is the point - a test that re-typed the selector
// would pass while the script's copy drifted.
//
// `[vcodec^=avc1]` is the part that matters and the part that was missing. `ext=mp4` constrains
// the CONTAINER, not the codec, and YouTube serves AV1 inside mp4 (format 398 at 720p, 399 at
// 1080p) at a lower bitrate than the equivalent H.264, so yt-dlp's default ranking prefers it.
// The download then succeeds and the file is unplayable where it counts: pose extraction runs
// on-device through AVFoundation (ADR 0015), which does not decode AV1 on the devices we target.
// That is the worst shape of bug - it looks like a good clip on disk and fails a whole stage
// later, far from the flag that caused it.
//
// Verified offline against real YouTube format metadata in test/harvestFormat.test.ts: without
// the predicate the selector resolves to an av01 stream, with it to avc1.
//
// The chain still ends in a bare `/b` on purpose. Making avc1 mandatory would turn "this one
// video has no H.264 rendition" into a hard failure mid-harvest, which is a worse trade than the
// bug being fixed - a search returning 8 candidates should not abort on the 6th. The last-resort
// branch can therefore still yield AV1, so main() checks the codec after the fact and says so
// loudly rather than letting it pass silently.
export const YT_DLP_FORMAT_SELECTOR =
  'bv*[ext=mp4][vcodec^=avc1][height<=720]+ba[ext=m4a]/b[ext=mp4][vcodec^=avc1][height<=720]/b[ext=mp4]/b';

/** yt-dlp reports H.264 as `avc1.<profile>`; anything else (av01, vp9, vp09) is a codec the
 *  on-device AVFoundation decoder may reject. Used for the post-download warning. */
export function isDeviceDecodable(vcodec: string | null | undefined): boolean {
  return typeof vcodec === 'string' && vcodec.startsWith('avc1');
}
