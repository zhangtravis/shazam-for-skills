// Pure naming rule for a recorded attempt - zero imports on purpose (no
// expo, no react-native) so this is unit-testable in plain Node. Ported
// from the old hackathon app's lib/attemptPaths.ts: expo-camera writes .mov
// on iOS, not .mp4, so a recording's real extension has to be read, not
// assumed. The resulting extension names the full-video upload object.

const FALLBACK_EXTENSION = 'mov';

export function extensionOf(uri: string): string {
  // Strip query/fragment first - a gallery ph://-style URI can carry a
  // ?ext=MOV suffix that would otherwise land in the extension.
  const lastSegment = uri.split(/[?#]/)[0].split('/').pop() ?? '';
  const dotIndex = lastSegment.lastIndexOf('.');
  if (dotIndex === -1 || dotIndex === lastSegment.length - 1) return FALLBACK_EXTENSION;
  return lastSegment.slice(dotIndex + 1).toLowerCase();
}
