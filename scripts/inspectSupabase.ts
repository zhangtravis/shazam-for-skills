// What is actually in the live project right now: rows, storage objects, and
// the current tolerance band.
//
//   npm run inspect --workspace scripts [skillId]
//
// Distinct from `npm run audit-rls`, which answers a narrower question - "can
// an anon client read these tables?" - by comparing anon and service row
// counts. This one uses the service key throughout and just reports contents.
//
// Read-only. Every query goes through SupabaseStore's client; nothing here
// writes, uploads, or deletes.
import 'dotenv/config';
import { SupabaseStore, VIDEO_CLIPS_BUCKET, RENDERED_FRAMES_BUCKET } from 'supabase-client';

const SKILL_ID = process.argv[2] || 'basketball-free-throw';

function heading(text: string) {
  console.log(`\n\x1b[1m${text}\x1b[0m`);
}

/** Storage is a nested tree - listing the bucket root returns prefixes, not
 * objects, so a naive list reports zero for a bucket that is full. */
async function countObjects(client: any, bucket: string, prefix = '', depth = 0): Promise<number> {
  if (depth > 4) return 0;
  const { data, error } = await client.storage.from(bucket).list(prefix, { limit: 1000 });
  if (error || !data) return 0;
  let total = 0;
  for (const entry of data) {
    // A folder has no id in the Storage API's listing.
    if (entry.id === null) total += await countObjects(client, bucket, prefix ? `${prefix}/${entry.name}` : entry.name, depth + 1);
    else total++;
  }
  return total;
}

async function main() {
  const store = new SupabaseStore('service');
  const client = (store as any).client;

  console.log(`Live contents for skill "${SKILL_ID}" — ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`);

  // ---------------------------------------------------------- video_clips
  const { data: clips, error: clipsErr } = await client
    .from('video_clips')
    .select('id, role, label, source, generation, processing_status, created_at')
    .order('created_at');
  if (clipsErr) throw new Error(`video_clips: ${clipsErr.message}`);

  const refs = clips.filter((c: any) => c.role === 'reference');
  const attempts = clips.filter((c: any) => c.role === 'attempt');

  heading(`video_clips — ${clips.length} total (${refs.length} reference, ${attempts.length} attempt)`);
  if (refs.length) {
    console.log('  reference:');
    for (const r of refs) {
      const cohort = r.generation?.cohort ? `  cohort=${r.generation.cohort}` : '';
      console.log(`    ${(r.label ?? r.id).padEnd(30)} source=${(r.source ?? 'null').padEnd(10)}${cohort}`);
    }
    const bySource = refs.reduce((a: Record<string, number>, r: any) => {
      const k = r.source ?? 'null';
      a[k] = (a[k] ?? 0) + 1;
      return a;
    }, {});
    console.log(`    → ${JSON.stringify(bySource)}`);
  }
  if (attempts.length) {
    const byStatus = attempts.reduce((a: Record<string, number>, r: any) => {
      const k = r.processing_status ?? 'null';
      a[k] = (a[k] ?? 0) + 1;
      return a;
    }, {});
    console.log(`  attempt: ${JSON.stringify(byStatus)}`);
  }

  // ------------------------------------------------------ pose_extractions
  const { count: extractionCount } = await client
    .from('pose_extractions')
    .select('id', { count: 'exact', head: true });
  heading(`pose_extractions — ${extractionCount ?? 0} total`);
  const latest = await store.getLatestPoseExtractionsForSkill(SKILL_ID, 'reference');
  console.log(`  ${latest.length} latest-per-clip for this skill's reference clips`);

  // -------------------------------------------------------- reference_bands
  const band = await store.getReferenceBand(SKILL_ID);
  heading(`reference_bands — ${band ? '1 row for this skill' : 'NONE for this skill'}`);
  if (band) {
    const n = band.source_extraction_ids?.length ?? 0;
    console.log(`  id=${band.id}  built from ${n} extraction(s)`);
    for (const [name, b] of Object.entries(band.metrics as any)) {
      const v = b as any;
      console.log(
        `    ${name.padEnd(24)} mean=${v.mean.toFixed(2).padStart(8)}  ` +
          `range=[${v.range[0].toFixed(2)}, ${v.range[1].toFixed(2)}]  n=${v.nClips}`,
      );
    }
    if (n < 5) {
      console.log(`  \x1b[33m!! ${n} clip(s) — below the floor of 5. Smoke-test artifact, not a reference (ADR 0011).\x1b[0m`);
    }
  }

  // --------------------------------------------------- attempt_evaluations
  const { count: evalCount } = await client
    .from('attempt_evaluations')
    .select('id', { count: 'exact', head: true });
  heading(`attempt_evaluations — ${evalCount ?? 0} total`);

  // ------------------------------------------------------------- storage
  heading('storage');
  for (const bucket of [VIDEO_CLIPS_BUCKET, RENDERED_FRAMES_BUCKET]) {
    console.log(`  ${bucket.padEnd(18)} ${await countObjects(client, bucket)} object(s)`);
  }
  console.log();
}

main().catch((err) => {
  console.error(`\n${err.message}`);
  process.exit(1);
});
