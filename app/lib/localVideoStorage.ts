import { Directory, File, Paths } from 'expo-file-system';
import { extensionOf } from './attemptPaths';

/**
 * Moves a just-recorded (or just-picked) clip out of wherever expo-camera/
 * expo-image-picker dropped it - typically a cache/tmp location the OS can
 * purge under storage pressure, and not a location we control the lifetime
 * of - into this app's own Documents directory, which iOS/Android both
 * document as "not cleared automatically". This is what makes a user's
 * recording durable on-device independent of what happens to the uploaded
 * copy server-side: coachWorker.ts deletes the Storage object once an
 * attempt finishes processing (nothing server-side needs the raw video
 * again after that - see docs/decisions/0013-*.md), so the on-device copy
 * this function creates is the ONLY copy of a user's footage that outlives
 * processing, matching how camera-roll-style apps already work (a video is
 * the user's local data, not something permanently mirrored to a cloud
 * account).
 *
 * `move`, not `copy`: avoids briefly holding two full copies of a
 * multi-megabyte clip, and nothing else needs the original transient path
 * once this returns - the caller should switch to the returned URI for
 * playback/upload, not keep using the old one.
 *
 * Best-effort: returns the ORIGINAL uri unchanged (not a null/throw) on any
 * failure, so an unexpected URI scheme or a filesystem permission hiccup
 * degrades to "the recording still uploads and plays from where it already
 * was" rather than blocking the whole record→upload flow over a storage
 * nicety.
 */
export function persistRecordingLocally(uri: string): string {
  try {
    const dir = new Directory(Paths.document, 'attempts');
    if (!dir.exists) dir.create({ intermediates: true });
    const dest = new File(dir, `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${extensionOf(uri)}`);
    const source = new File(uri);
    source.move(dest);
    return dest.uri;
  } catch (err) {
    console.warn('[localVideoStorage] could not persist recording to Documents, continuing from the original location:', err);
    return uri;
  }
}
