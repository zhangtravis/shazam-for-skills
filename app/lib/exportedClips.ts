import { Directory } from 'expo-file-system';

// VideoUploadPreparation.swift writes each export to
// Documents/upload-clips/<uuid>/upload.mp4. This marker is the only thing that
// tells an export (ours to delete) from the athlete's own recording or library
// file (never ours), so deletion is refused for any other path.
export const EXPORT_DIR_MARKER = '/upload-clips/';

export function isExportedCopy(uri: string): boolean {
  const rest = uri.split(EXPORT_DIR_MARKER)[1];
  // Require <uuid>/<file>; a bare directory or a missing uuid is not an export.
  return rest !== undefined && rest.split('/').filter(Boolean).length >= 2;
}

/** Deletes an exported upload copy (its whole <uuid> directory). Returns
 * false, touching nothing, for any file that is not an export. */
export function deleteExportedCopy(uri: string): boolean {
  if (!isExportedCopy(uri)) return false;
  const [root, rest] = uri.split(EXPORT_DIR_MARKER);
  const uuid = rest.split('/').filter(Boolean)[0];
  try {
    const directory = new Directory(`${root}${EXPORT_DIR_MARKER}${uuid}`);
    if (directory.exists) directory.delete();
    return true;
  } catch (err) {
    console.warn(`[exportedClips] could not delete ${uri}; it stays until the next cleanup:`, err);
    return false;
  }
}
