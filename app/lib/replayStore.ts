import { File, Paths } from 'expo-file-system';

/** Which local video belongs to which attempt, and where each phase's key
 * frame sits in it, so the results page can replay the athlete's own clip.
 * The video itself never leaves the phone (ADR 0014/0015); this is only the
 * index to it. Same small-JSON-in-Documents pattern as skillPreference.ts.
 * Seek times come from the exact stillSeekMs values the stills were grabbed
 * at, so the frozen replay frame and the still are the same instant. */
export interface ReplayEntry { videoUri: string; phaseSeekMs: Record<string, number>; savedAt: number }

/** Bounded so the index cannot grow forever. Entries beyond this are
 * attempts old enough that their flipbook fallback is fine. */
export const MAX_REPLAYS = 50;
const REPLAY_FILE = 'replays.json';

function indexFile(): File { return new File(Paths.document, REPLAY_FILE); }

function readIndex(): Record<string, ReplayEntry> {
  try {
    const file = indexFile();
    if (!file.exists) return {};
    const parsed: unknown = JSON.parse(file.textSync());
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, ReplayEntry>) : {};
  } catch (err) {
    console.warn('[replayStore] could not read the replay index; replays fall back to stills:', err);
    return {};
  }
}

export function saveReplay(attemptId: string, entry: Omit<ReplayEntry, 'savedAt'>): void {
  try {
    const index = readIndex();
    index[attemptId] = { ...entry, savedAt: Date.now() };
    const kept = Object.entries(index).sort(([, a], [, b]) => b.savedAt - a.savedAt).slice(0, MAX_REPLAYS);
    indexFile().write(JSON.stringify(Object.fromEntries(kept)));
  } catch (err) {
    console.warn(`[replayStore] could not save the replay for ${attemptId}; its results will show stills:`, err);
  }
}

export function readReplay(attemptId: string): ReplayEntry | null {
  const entry = readIndex()[attemptId];
  if (!entry) return null;
  try {
    if (!new File(entry.videoUri).exists) {
      console.warn(`[replayStore] video for ${attemptId} is gone (${entry.videoUri}); showing stills`);
      return null;
    }
  } catch (err) {
    console.warn(`[replayStore] could not check the video for ${attemptId}:`, err);
    return null;
  }
  return entry;
}
