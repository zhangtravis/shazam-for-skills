// Downloads reference clips from the private `video-clips` bucket into
// ./downloads, driven by whatever video_clips rows exist for a given skill
// (role='reference') - so this stays correct as more clips/angles get
// added, without hardcoding filenames here.
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { SupabaseStore, VIDEO_CLIPS_BUCKET } from 'supabase-client';
import { formatRunSummary, runExitCode, type RunTally } from './runReport';

const SKILL_ID = process.argv[2] || 'basketball-free-throw';

async function main() {
  const store = new SupabaseStore('service');

  const clips = await store.getVideoClips(SKILL_ID, 'reference');
  if (clips.length === 0) {
    console.log(`No reference video_clips rows for skill "${SKILL_ID}" - nothing to download.`);
    return;
  }

  fs.mkdirSync('downloads', { recursive: true });
  const tally: RunTally = { completed: 0, skipped: 0 };

  for (const clip of clips) {
    try {
      const buffer = await store.downloadObject(VIDEO_CLIPS_BUCKET, clip.storage_path);
      const destPath = path.join('downloads', `${clip.label}.mp4`);
      fs.writeFileSync(destPath, Buffer.from(buffer));
      console.log(`  ${clip.label} -> ${destPath}`);
      tally.completed++;
    } catch (e) {
      console.error(`  ${clip.label}: FAILED (${e instanceof Error ? e.message : String(e)})`);
      tally.skipped++;
    }
  }

  console.log(`\n${formatRunSummary(tally, { verb: 'Downloaded', noun: 'clip' })}`);
  // process.exitCode, not process.exit: the summary line above still has to
  // flush, and it is the entire point of the run.
  process.exitCode = runExitCode(tally);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
