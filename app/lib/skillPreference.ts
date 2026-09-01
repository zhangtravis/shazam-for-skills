import { File, Paths } from 'expo-file-system';

/** Which skill the record screen was last set to, remembered across launches.
 *
 * A single small JSON file through `expo-file-system` - already a dependency,
 * already the way `localVideoStorage.ts` writes to Documents - rather than
 * AsyncStorage, which would be a new NATIVE module and therefore a new EAS
 * build for one string.
 *
 * Synchronous on purpose, via `textSync`/`write`: the record screen seeds
 * `useState` with the stored value directly instead of rendering the wrong
 * skill for a frame and correcting it in an effect. (`File` implements `Blob`,
 * so its `text()` is Blob's ASYNC one - `textSync()` is the sync read.) */
const PREFERENCE_FILE = 'skill-preference.json';

function preferenceFile(): File {
  return new File(Paths.document, PREFERENCE_FILE);
}

/** The stored skill id, or null if nothing usable is stored.
 *
 * Best-effort, matching `localVideoStorage.ts`'s precedent: a missing,
 * corrupt, or unreadable preference degrades to "no preference" rather than
 * blocking the capture screen from rendering at all. Never silent, though -
 * an actual filesystem failure is warned about, since that is a real problem
 * even when this particular caller can shrug it off. */
export function readStoredSkill(): string | null {
  try {
    const file = preferenceFile();
    if (!file.exists) return null;
    const parsed: unknown = JSON.parse(file.textSync());
    return typeof parsed === 'string' && parsed.length > 0 ? parsed : null;
  } catch (err) {
    console.warn('[skillPreference] could not read the stored skill, falling back to the default:', err);
    return null;
  }
}

export function storeSkill(skill: string): void {
  try {
    preferenceFile().write(JSON.stringify(skill));
  } catch (err) {
    console.warn('[skillPreference] could not store the selected skill; it will not survive a relaunch:', err);
  }
}

/**
 * Which skill the record screen should start on.
 *
 * `available` is what `GET /v1/skills` returned, which is
 * `SELECT DISTINCT skill FROM video_clips` - skills with ingested data, not
 * every skill with a definition file. A skill can therefore LEAVE that list,
 * and a stored id pointing at one that did would otherwise sit in the picker
 * looking selectable and fail later at `getReferenceBand` with a 404.
 *
 * An empty `available` means the list has not arrived yet (or the request
 * failed), not that nothing is available - so a stored choice is trusted in
 * that case rather than discarded, which keeps a cold start from flashing the
 * fallback skill before settling on the right one.
 */
export function resolveInitialSkill(stored: string | null, available: string[], fallback: string): string {
  if (available.length === 0) return stored ?? fallback;
  if (stored && available.includes(stored)) return stored;
  return available.includes(fallback) ? fallback : available[0];
}
