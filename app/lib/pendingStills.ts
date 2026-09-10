// Everything the flaw-callout pass needs, on disk, so it survives the app
// being navigated away from, backgrounded, or killed during the ~15-20s the
// coach takes (ADR 0012).
//
// Why on disk at all: pass 2 needs the four raw JPEGs and the key-frame
// landmarks. PoseExtractor.extractStills writes its JPEGs into the OS temp
// directory, which is purgeable, and the landmarks exist only in memory.
// Lose either and the callout is gone PERMANENTLY - not merely deferred -
// because GET /v1/attempts deliberately never selects `landmarks` (2.73 MB
// per row, TOASTed; it is what timed out the history list), so the app
// cannot fetch back the coordinates to re-draw, and re-extracting from the
// still-local video would cost minutes of MediaPipe inference to recover one
// circle. ~0.8 MB per in-flight attempt is the cheap side of that trade.
//
// Same move as localVideoStorage.ts, and the same reasoning: out of a
// location the OS can reclaim, into Documents, which both platforms document
// as not cleared automatically.
import { Directory, File, Paths } from 'expo-file-system';
import type { Landmark, Phase, Side } from 'pipeline';

const ROOT = 'pending-stills';
const INPUTS_FILE = 'inputs.json';

export interface PendingPhase {
  /** Local `file://` path of the raw JPEG, after the move into Documents. */
  stillPath: string;
  landmarks: Landmark[];
}

export interface PendingStills {
  skill: string;
  extractionId: string;
  side: Side;
  /** Epoch ms, written at save time. The resume sweep uses this rather than
   * a filesystem mtime, which is not exposed uniformly and is not worth a
   * native call to read. */
  createdAt: number;
  phases: Record<Phase, PendingPhase>;
}

function rootDir(): Directory {
  const dir = new Directory(Paths.document, ROOT);
  if (!dir.exists) dir.create({ intermediates: true });
  return dir;
}

function attemptDir(attemptId: string): Directory {
  return new Directory(rootDir(), attemptId);
}

/**
 * Moves this attempt's raw stills into Documents and writes the metadata
 * beside them:
 *
 *   Paths.document/pending-stills/<attemptId>/<phase>.jpg
 *   Paths.document/pending-stills/<attemptId>/inputs.json
 *
 * NEVER throws - like `persistRecordingLocally`, a storage hiccup here must
 * not fail the attempt. But it is NOT a fire-and-forget best-effort: pass 1
 * (the base skeleton) has NOT rendered yet at the time this is called, and
 * `index.tsx` renders pass 1 from THIS FUNCTION'S RETURN VALUE - so if this
 * silently did nothing on failure, as it used to, pass 1 would render zero
 * stills with no error surfaced, forever. Callers must use what this
 * returns, falling back to their own in-memory paths for anything it could
 * not move (see `resolvePass1Inputs` below) - losing only pass 2's
 * restart-survival guarantee for that phase, never pass 1 itself.
 *
 * Per-phase try/catch, not one big one: one unmovable JPEG (corrupt temp
 * file, race with the OS reclaiming it) must not cost the other three -
 * returns whatever subset actually moved, or `null` if none did.
 *
 * `moveSync`, not `copy`: no reason to hold two copies of four JPEGs, and
 * nothing needs the temp path again once this returns.
 */
export function savePendingStills(attemptId: string, inputs: PendingStills): Record<Phase, PendingPhase> | null {
  let dir: Directory;
  try {
    dir = attemptDir(attemptId);
    if (!dir.exists) dir.create({ intermediates: true });
  } catch (err) {
    console.warn(`[pendingStills] could not create a directory for ${attemptId}; none of pass 2's inputs were persisted:`, err);
    return null;
  }

  const moved: Partial<Record<Phase, PendingPhase>> = {};
  for (const [phase, { stillPath, landmarks }] of Object.entries(inputs.phases) as [Phase, PendingPhase][]) {
    try {
      const dest = new File(dir, `${phase}.jpg`);
      new File(stillPath).moveSync(dest);
      moved[phase] = { stillPath: dest.uri, landmarks };
    } catch (err) {
      console.warn(`[pendingStills] could not move the still for ${attemptId}/${phase}; that phase loses pass 2's restart-survival guarantee:`, err);
    }
  }

  if (Object.keys(moved).length === 0) return null;

  try {
    new File(dir, INPUTS_FILE).write(JSON.stringify({ ...inputs, phases: moved }));
  } catch (err) {
    console.warn(`[pendingStills] could not write inputs.json for ${attemptId}; the callout pass will not survive a restart:`, err);
  }

  return moved as Record<Phase, PendingPhase>;
}

/**
 * What pass 1 should actually render from: whatever `savePendingStills` just
 * persisted for a phase, falling back to `fallback`'s pre-move entry (still
 * sitting at its original, OS-reclaimable temp path) for any phase the save
 * could not move. Pure and synchronous so it is trivially testable on its
 * own - the fix for C2 (a `savePendingStills` failure used to render zero
 * stills for pass 1, with no error surfaced) lives entirely in this
 * function's one line of fallback logic.
 */
export function resolvePass1Inputs(
  phases: Phase[],
  saved: Partial<Record<Phase, PendingPhase>> | null,
  fallback: Record<Phase, PendingPhase>,
): Record<Phase, PendingPhase> {
  return Object.fromEntries(phases.map((phase) => [phase, saved?.[phase] ?? fallback[phase]])) as Record<Phase, PendingPhase>;
}

/** Null when this attempt has nothing pending - already rendered, never
 * saved, or cleared. Callers treat null as "nothing to do", never an error. */
export function readPendingStills(attemptId: string): PendingStills | null {
  try {
    const file = new File(attemptDir(attemptId), INPUTS_FILE);
    if (!file.exists) return null;
    return JSON.parse(file.textSync()) as PendingStills;
  } catch (err) {
    console.warn(`[pendingStills] unreadable inputs for ${attemptId}, treating as absent:`, err);
    return null;
  }
}

/** Call ONLY after the callout upload has actually succeeded. Clearing
 * early is what turns a retryable failure into a permanent one. */
export function clearPendingStills(attemptId: string): void {
  try {
    const dir = attemptDir(attemptId);
    if (dir.exists) dir.delete();
  } catch (err) {
    console.warn(`[pendingStills] could not clear ${attemptId}:`, err);
  }
}

/** Every attempt still awaiting a callout. Drives the resume pass on launch,
 * which is also the only cleanup this directory has - see
 * components/CalloutRenderer.tsx. */
export function listPendingAttemptIds(): string[] {
  try {
    return rootDir()
      .list()
      .filter((entry): entry is Directory => entry instanceof Directory)
      .map((entry) => entry.name)
      .filter(Boolean);
  } catch (err) {
    console.warn('[pendingStills] could not list pending attempts:', err);
    return [];
  }
}
