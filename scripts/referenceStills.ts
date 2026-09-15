import { referencePresentation } from 'skill-registry';
// Caching a freshly-ingested reference clip's skeleton stills, as part of
// ingestion rather than as a separate step someone has to remember.
//
// This exists because forgetting it is invisible until much later and looks
// like a different bug entirely: `golf-iron-swing` ingested cleanly, banded
// cleanly, and analyzed attempts correctly, but every COACH panel in the app
// read "Not detected" - because `rendered-frames/<skill>/<extractionId>/
// <phase>.jpg` had never been written for it. `api/src/media.ts` signs that
// exact path from the reference clip's LATEST extraction, so an extraction
// row without matching stills is silently un-renderable. Basketball only
// looked fine because the older multi-step flow (`download-references` ->
// `extract-references` -> `render-frames`) had run `render-frames` by hand.
//
// Writing the stills next to the extraction row that keys them is what keeps
// the two from diverging again. `renderExtractionStills.ts`
// (`npm run render-frames`) stays as the backfill/recovery path for clips
// ingested before this existed.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FrameLandmarks, Phases, Side } from 'pipeline';
import type { SupabaseStore, SkillId } from 'supabase-client';
import { renderKeyFrameStills } from './renderKeyFrameStills';

const HERE = path.dirname(fileURLToPath(import.meta.url));
/** Absolute, not relative: ingestion is documented to run from `scripts/`,
 * but a work directory that silently lands somewhere else when it doesn't is
 * the kind of thing nobody notices until the disk fills up. */
const WORK_DIR = path.join(HERE, 'output', 'rendered_frames');

export interface CacheReferenceStillsInput {
  store: SupabaseStore;
  skill: SkillId;
  /** The `pose_extractions` row these stills belong to - it keys their
   * storage path, so it must be the row just written for this clip. */
  extractionId: string;
  /** The local clip, still in the inbox: call this BEFORE archiving it. */
  videoPath: string;
  fps: number;
  landmarks: FrameLandmarks[];
  phases: Phases;
  side: Side;
}

/**
 * Renders and uploads this reference extraction's key-frame stills.
 *
 * Never throws. By the time this runs the extraction row is already in the
 * database and the clip is about to be archived, and re-ingesting costs a
 * full Xcode + Simulator cycle per clip - so a missing ffmpeg must not cost
 * all of that. It warns loudly instead, naming the command that fixes it,
 * which is the difference between "a skill needs one command run" and the
 * silent gap this module exists to close.
 */
export async function cacheReferenceStills({
  store, skill, extractionId, videoPath, fps, landmarks, phases, side,
}: CacheReferenceStillsInput): Promise<void> {
  try {
    const presentation = referencePresentation(extractionId, phases);
    await renderKeyFrameStills({
      store,
      skill,
      extractionId: presentation.renderId,
      source: { kind: 'fromVideo', videoPath, fps },
      landmarks,
      phases: presentation.phases,
      side,
      // Omitted on purpose: a reference clip is the gold standard, so there
      // is no flaw to circle (see renderKeyFrameStills.ts).
      workDir: WORK_DIR,
    });
  } catch (err) {
    console.warn(
      `    WARNING: could not cache reference stills for extraction ${extractionId}: ` +
        `${err instanceof Error ? err.message : String(err)}\n` +
        `    The clip is ingested and banded, but the app will show "Not detected" in its COACH ` +
        `panels until you run: npm run render-frames ${skill}`,
    );
  }
}
