// Caches skeleton-overlay stills for each reference clip's current pose
// extraction into the `rendered-frames` bucket, so a later attempt-review
// UI can pull them for side-by-side comparison WITHOUT re-running browser
// MediaPipe extraction or re-rendering on every read.
//
// Uploads, per reference clip's most recent pose_extractions row:
//   rendered-frames/<skill>/<pose_extraction_id>/<phase>.png
//
// No flaw-callout marker is drawn - a reference still is the gold standard
// by definition, nothing to flag. Uploaded stills are keyed by
// pose_extraction_id, so re-running `extractReferencePoses.ts` (which
// writes a NEW extraction row) naturally produces a new, distinct set of
// stills rather than silently overwriting the old ones.
//
// Numeric data (phases, metrics, tolerance bands) is NOT cached here - it's
// already natively queryable straight from `pose_extractions`/
// `reference_bands` in Postgres, so a separate JSON cache would just be a
// second copy that can drift from the source of truth.
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { type Phase } from 'pipeline';
import { SupabaseStore, RENDERED_FRAMES_BUCKET, renderedFramePath } from 'supabase-client';
import { probeVideo } from './probeVideo';
import { renderAnnotatedFrame } from './renderAnnotatedFrame';

const SKILL_ID = process.argv[2] || 'basketball-free-throw';
const DOWNLOADS_DIR = 'downloads';
const WORK_DIR = 'output/rendered_frames';
const PHASES: Phase[] = ['setup', 'dip', 'release', 'followThrough'];

async function main() {
  const store = new SupabaseStore('service');
  await store.ensureBucket(RENDERED_FRAMES_BUCKET);

  const extractions = await store.getLatestPoseExtractionsForSkill(SKILL_ID, 'reference');
  if (extractions.length === 0) throw new Error(`no reference pose_extractions for skill "${SKILL_ID}" - run "npm run extract-references" first`);

  fs.mkdirSync(WORK_DIR, { recursive: true });

  for (const extraction of extractions) {
    const label = extraction.clip.label ?? extraction.clip.id;
    const clipPath = path.join(DOWNLOADS_DIR, `${label}.mp4`);
    if (!fs.existsSync(clipPath)) {
      console.warn(`skip ${label}: ${clipPath} missing - run "npm run download-references" first`);
      continue;
    }
    if (!extraction.shooting_side) {
      console.warn(`skip ${label}: extraction ${extraction.id} has no shooting_side recorded`);
      continue;
    }

    console.log(`\n[${label}] extraction ${extraction.id}`);
    const probe = await probeVideo(clipPath);

    for (const phase of PHASES) {
      const frameIdx = extraction.key_frames[phase];
      const fl = extraction.landmarks[frameIdx];
      if (!fl?.detected || !fl.image) {
        console.warn(`  ${phase}: frame ${frameIdx} not detected, skipping still`);
        continue;
      }
      const stillLocal = path.join(WORK_DIR, `${extraction.id}_${phase}.png`);
      await renderAnnotatedFrame({
        videoPath: clipPath,
        timestampSeconds: frameIdx / probe.fps,
        imageLandmarks: fl.image,
        side: extraction.shooting_side,
        priorityJoint: null, // reference = gold standard, no flaw callout
        outPath: stillLocal,
      });
      const remotePath = renderedFramePath(SKILL_ID, extraction.id, phase);
      await store.uploadObject(RENDERED_FRAMES_BUCKET, remotePath, fs.readFileSync(stillLocal), 'image/png');
      console.log(`  uploaded ${remotePath}`);
    }
  }

  console.log('\nDone. Reference stills cached in the rendered-frames bucket.');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
