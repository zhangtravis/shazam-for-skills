// One-time (or as-needed) registration of curated reference clips: uploads
// each local file in ./downloads/ to the `video-clips` bucket under the
// reference/ prefix and creates its `video_clips` row if one doesn't
// already exist for that (skill, label). Safe to re-run - existing labels
// are skipped, not duplicated.
//
// Usage: npx tsx seedReferenceClips.ts [skillId] [label ...]
//        npx tsx seedReferenceClips.ts [skillId] --all
//
// Requires explicit labels, or --all to register every .mp4 in downloads/. "Every mp4 in
// a folder" is not a curation policy (ADR 0011) - it's also the exact mechanism behind
// issue #39 (a clip landed in downloads/, got seeded as a reference, then got run as an
// attempt from that same folder and graded against a band it helped define). Prefer
// `npm run ingest-references-ios` for new reference clips - see
// scripts/reference-inbox/README.md.
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { SupabaseStore, VIDEO_CLIPS_BUCKET, videoClipPath } from 'supabase-client';

const SKILL_ID = process.argv[2] || 'basketball-free-throw';
const ALL = process.argv.includes('--all');
const labels = process.argv.slice(3).filter((a) => !a.startsWith('--'));

async function main() {
  const store = new SupabaseStore('service');
  await store.ensureBucket(VIDEO_CLIPS_BUCKET);

  if (labels.length === 0 && !ALL) {
    console.error(
      'No labels given. Pass explicit labels, or --all to register every mp4 in downloads/ ' +
        '(see the note at the top of this file - issue #39).',
    );
    process.exit(1);
  }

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
