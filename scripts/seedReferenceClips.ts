// One-time (or as-needed) registration of curated reference clips: uploads
// each local file in ./downloads/ to the `video-clips` bucket under the
// reference/ prefix and creates its `video_clips` row if one doesn't
// already exist for that (skill, label). Safe to re-run - existing labels
// are skipped, not duplicated.
//
// Usage: npx tsx seedReferenceClips.ts [skillId] [label ...]
// With no labels, registers every .mp4 found in downloads/.
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { SupabaseStore, VIDEO_CLIPS_BUCKET, videoClipPath } from 'supabase-client';

const SKILL_ID = process.argv[2] || 'basketball-free-throw';
const labels = process.argv.slice(3);

async function main() {
  const store = new SupabaseStore('service');
  await store.ensureBucket(VIDEO_CLIPS_BUCKET);

  const targets = labels.length
    ? labels
    : fs
        .readdirSync('downloads')
        .filter((f) => f.endsWith('.mp4'))
        .map((f) => f.replace(/\.mp4$/, ''));

  if (targets.length === 0) {
    console.log('No local clips found in downloads/ - nothing to seed.');
    return;
  }

  for (const label of targets) {
    const existing = await store.getVideoClipByLabel(SKILL_ID, label);
    if (existing) {
      console.log(`  ${label}: already registered (video_clips.id=${existing.id}) - skipping`);
      continue;
    }

    const localPath = path.join('downloads', `${label}.mp4`);
    if (!fs.existsSync(localPath)) {
      console.warn(`  ${label}: ${localPath} not found locally - skipping`);
      continue;
    }

    const storagePath = videoClipPath(SKILL_ID, 'reference', `${label}.mp4`);
    await store.uploadObject(VIDEO_CLIPS_BUCKET, storagePath, fs.readFileSync(localPath), 'video/mp4');
    const clip = await store.createVideoClip({ skill: SKILL_ID, role: 'reference', label, storagePath });
    console.log(`  ${label}: uploaded + registered (video_clips.id=${clip.id})`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
