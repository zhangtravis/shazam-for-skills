import { referencePresentation } from 'skill-registry';
// Caches skeleton-overlay stills for each reference clip's current pose
// extraction into the `rendered-frames` bucket, so a later attempt-review
// UI can pull them for side-by-side comparison WITHOUT re-running browser
// MediaPipe extraction or re-rendering on every read.
//
// Uploads, per reference clip's most recent pose_extractions row:
//   rendered-frames/<skill>/<pose_extraction_id>/<phase>.jpg
//
// No flaw-callout marker is drawn - a reference still is the gold standard
// by definition, nothing to flag (see renderKeyFrameStills.ts). Uploaded
// stills are keyed by pose_extraction_id, so re-running
// `extractReferencePoses.ts` (which writes a NEW extraction row) naturally
// produces a new, distinct set of stills rather than silently overwriting
// the old ones.
//
// Numeric data (phases, metrics, tolerance bands) is NOT cached here - it's
// already natively queryable straight from `pose_extractions`/
// `reference_bands` in Postgres, so a separate JSON cache would just be a
// second copy that can drift from the source of truth.
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { SupabaseStore } from 'supabase-client';
import { probeVideo } from './probeVideo';
import { formatRunSummary, runExitCode, type RunTally } from './runReport';
import { renderKeyFrameStills } from './renderKeyFrameStills';
import { diskLandmarksCache } from './landmarksCache';

const SKILL_ID = process.argv[2] || 'basketball-free-throw';
const DOWNLOADS_DIR = 'downloads';
const WORK_DIR = 'output/rendered_frames';

async function main() {
  const store = new SupabaseStore('service', { landmarksCache: diskLandmarksCache() });

  const extractions = await store.getLatestPoseExtractionsForSkill(SKILL_ID, 'reference');
  if (extractions.length === 0) throw new Error(`no reference pose_extractions for skill "${SKILL_ID}" - run "npm run extract-references" first`);

  const tally: RunTally = { completed: 0, skipped: 0 };

  for (const extraction of extractions) {
    const label = extraction.clip.label ?? extraction.clip.id;
    const clipPath = path.join(DOWNLOADS_DIR, `${label}.mp4`);
    if (!fs.existsSync(clipPath)) {
      console.warn(`skip ${label}: ${clipPath} missing - run "npm run download-references" first`);
      tally.skipped++;
      continue;
    }
    if (!extraction.shooting_side) {
      console.warn(`skip ${label}: extraction ${extraction.id} has no shooting_side recorded`);
      tally.skipped++;
      continue;
    }

    console.log(`\n[${label}] extraction ${extraction.id}`);
    const probe = await probeVideo(clipPath);

    const presentation = referencePresentation(extraction.id, extraction.key_frames);
    await renderKeyFrameStills({
      store,
      skill: SKILL_ID,
      extractionId: presentation.renderId,
      source: { kind: 'fromVideo', videoPath: clipPath, fps: probe.fps },
      landmarks: extraction.landmarks,
      phases: presentation.phases,
      side: extraction.shooting_side,
      workDir: WORK_DIR,
    });
    tally.completed++;
  }

  console.log(`\n${formatRunSummary(tally, { verb: 'Rendered', noun: 'extraction' })}`);
  // process.exitCode, not process.exit: the summary line above still has to
  // flush, and it is the entire point of the run.
  process.exitCode = runExitCode(tally);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
