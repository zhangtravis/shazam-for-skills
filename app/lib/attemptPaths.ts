// Pure naming/mime rules for a recorded attempt - zero imports on purpose
// (no expo, no react-native) so this is unit-testable in plain Node. Ported
// from the old hackathon app's lib/attemptPaths.ts, which already solved
// this correctly: expo-camera writes .mov on iOS, not .mp4 - a video's
// storage path (and the Content-Type it's uploaded with) has to match its
// REAL container format, not an assumed one, or playback breaks downstream
// (the static server's MIME lookup - see scripts/staticServer.ts - trusts
// the file extension, and a .mov file served as video/mp4 can fail to decode).

const MIME_BY_EXTENSION: Record<string, string> = {
  mov: 'video/quicktime',
  mp4: 'video/mp4',
  m4v: 'video/x-m4v',
};
const FALLBACK_EXTENSION = 'mov';
const FALLBACK_MIME = 'video/quicktime';

export function extensionOf(uri: string): string {
  // Strip query/fragment first - a gallery ph://-style URI can carry a
  // ?ext=MOV suffix that would otherwise land in the extension.
  const lastSegment = uri.split(/[?#]/)[0].split('/').pop() ?? '';
  const dotIndex = lastSegment.lastIndexOf('.');
  if (dotIndex === -1 || dotIndex === lastSegment.length - 1) return FALLBACK_EXTENSION;
  return lastSegment.slice(dotIndex + 1).toLowerCase();
}

export function mimeTypeFor(extension: string): string {
  return MIME_BY_EXTENSION[extension.toLowerCase()] ?? FALLBACK_MIME;
}
