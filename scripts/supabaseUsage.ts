// Read-only Supabase usage report with budgets. Exits 1 when any budget is
// breached, so it can gate a deploy or run on a schedule.
//
//   npm run usage-report --workspace scripts
//
// Why it exists: the 2026-09 "Egress Exceeded" notice was the first sign of
// several silent leaks - stills re-downloaded on every poll, landmark rows
// fetched ~4,000 times, 562 MB of unreachable storage, a cron log growing
// ~550 MB a year. Each was visible in the database weeks earlier to anyone
// who looked. This looks.
//
// Egress itself is not queryable from SQL; check the dashboard (Organization
// -> Usage) for that. Everything that GROWS is here. Queries go through
// `supabase db query --linked` (the Management API), so no database password
// is needed - the same access scripts/hostingMigrations.ts uses.
import path from 'node:path';
import { LANDMARK_DECIMALS } from 'pipeline';
import { fileURLToPath } from 'node:url';
import { deadObjects, loadStorageInventory, queryLinked, staleReferenceStills } from './storageInventory';

const MB = 1024 * 1024;

/** Supabase free-plan quotas at the time of writing, and the fraction of
 * each this project should stay under so there is room to react. */
export const BUDGETS = {
  databaseBytes: 0.7 * 500 * MB,
  storageBytes: 0.7 * 1024 * MB,
  /** Stills at a path the API will never sign (see `unreachableStills`). */
  unreachableStillBytes: 0,
  /** Videos with no video_clips row pointing at them. */
  orphanVideoBytes: 0,
  /** Served reference stills not rendered from their current key frame. */
  staleReferenceStills: 0,
  /** ADR 0015: attempt videos never leave the phone. Anything here came from
   * dev tooling (devtools/review live runs, scripts/analyzeAttempt.ts). */
  attemptVideoBytes: 100 * MB,
  /** purge-cron-run-details keeps one day; the 10s wake-up writes 8,640/day. */
  cronRunDetailRows: 20_000,
  /** Stored landmarks must carry no more precision than pipeline rounds to;
   * more means a write path skipped `quantizeLandmarks`, and the row stores
   * ~3x bigger. Byte size alone cannot tell that apart from a longer clip. */
  landmarkDecimals: LANDMARK_DECIMALS,
} as const;

export interface UsageSnapshot {
  databaseBytes: number;
  poseExtractionsBytes: number;
  storageBytes: number;
  storageByBucket: Record<string, { objects: number; bytes: number }>;
  unreachableStills: number;
  unreachableStillBytes: number;
  orphanVideoBytes: number;
  staleReferenceStills: number;
  attemptVideoBytes: number;
  cronRunDetailRows: number;
  queueArchiveRows: number;
  authUsers: number;
  authUsersWithoutAttempts: number;
  /** Average stored landmark size of the newest attempts (context only). */
  recentAttemptLandmarkBytes: number | null;
  /** Average bytes of rendered stills per recent attempt (context only): the
   * largest thing an attempt writes to Storage, and the next lever if storage
   * grows (a lower JPEG quality shipped 2026-09-16 needs an EAS build). */
  recentAttemptStillBytes: number | null;
  /** Most decimal places any of those rows stores; null when there are none. */
  recentAttemptLandmarkDecimals: number | null;
  recentAttempts: number;
}

export interface Finding {
  check: string;
  value: string;
  budget: string;
  ok: boolean;
}

/** Few enough that a regression shows within a day of testing. */
const RECENT_ATTEMPTS = 5;

const mb = (bytes: number) => `${(bytes / MB).toFixed(1)} MB`;
const kb = (bytes: number) => `${Math.round(bytes / 1024)} KB`;

export function evaluateUsage(snapshot: UsageSnapshot, budgets: typeof BUDGETS = BUDGETS): Finding[] {
  const findings: Finding[] = [
    { check: 'database size', value: mb(snapshot.databaseBytes), budget: mb(budgets.databaseBytes), ok: snapshot.databaseBytes <= budgets.databaseBytes },
    { check: 'storage size', value: mb(snapshot.storageBytes), budget: mb(budgets.storageBytes), ok: snapshot.storageBytes <= budgets.storageBytes },
    { check: `unreachable stills (${snapshot.unreachableStills})`, value: mb(snapshot.unreachableStillBytes), budget: mb(budgets.unreachableStillBytes), ok: snapshot.unreachableStillBytes <= budgets.unreachableStillBytes },
    { check: 'videos with no clip row', value: mb(snapshot.orphanVideoBytes), budget: mb(budgets.orphanVideoBytes), ok: snapshot.orphanVideoBytes <= budgets.orphanVideoBytes },
    { check: 'stale reference stills (render-frames)', value: String(snapshot.staleReferenceStills), budget: String(budgets.staleReferenceStills), ok: snapshot.staleReferenceStills <= budgets.staleReferenceStills },
    { check: 'attempt videos in storage', value: mb(snapshot.attemptVideoBytes), budget: mb(budgets.attemptVideoBytes), ok: snapshot.attemptVideoBytes <= budgets.attemptVideoBytes },
    { check: 'cron run log rows', value: String(snapshot.cronRunDetailRows), budget: String(budgets.cronRunDetailRows), ok: snapshot.cronRunDetailRows <= budgets.cronRunDetailRows },
  ];
  if (snapshot.recentAttemptLandmarkDecimals !== null) {
    findings.push({
      check: `landmark decimals stored (newest ${snapshot.recentAttempts})`,
      value: String(snapshot.recentAttemptLandmarkDecimals),
      budget: String(budgets.landmarkDecimals),
      ok: snapshot.recentAttemptLandmarkDecimals <= budgets.landmarkDecimals,
    });
  }
  return findings;
}

const USAGE_SQL = `
with recent as (
  select pg_column_size(e.landmarks) size,
    -- Frame 0 is enough: quantization applies to a whole array at once.
    (select max(length(split_part(coordinate.value::text, '.', 2)))
       from jsonb_array_elements(e.landmarks->0->'image') as point, jsonb_array_elements(point.value) as coordinate) decimals
    ,(select coalesce(sum((o.metadata->>'size')::bigint), 0) from storage.objects o
      where o.bucket_id = 'rendered-frames' and o.name like '%/' || e.id::text || '/%') still_bytes
  from public.pose_extractions e join public.video_clips c on c.id = e.clip_id
  where c.role = 'attempt' order by e.created_at desc limit ${RECENT_ATTEMPTS}
)
select json_build_object(
  'databaseBytes', pg_database_size(current_database()),
  'poseExtractionsBytes', pg_total_relation_size('public.pose_extractions'),
  'storageByBucket', coalesce((select json_object_agg(bucket_id, json_build_object('objects', n, 'bytes', bytes))
    from (select bucket_id, count(*) n, coalesce(sum((metadata->>'size')::bigint), 0) bytes from storage.objects group by 1) b), '{}'::json),
  'attemptVideoBytes', (select coalesce(sum((metadata->>'size')::bigint), 0) from storage.objects where bucket_id = 'video-clips' and name like '%/attempt/%'),
  'cronRunDetailRows', (select count(*) from cron.job_run_details),
  'queueArchiveRows', (select count(*) from pgmq.a_evaluate_jobs),
  'authUsers', (select count(*) from auth.users),
  'authUsersWithoutAttempts', (select count(*) from auth.users u where not exists (select 1 from public.video_clips c where c.user_id = u.id)),
  'recentAttemptLandmarkBytes', (select avg(size)::bigint from recent),
  'recentAttemptLandmarkDecimals', (select max(decimals) from recent),
  'recentAttemptStillBytes', (select avg(still_bytes)::bigint from recent where still_bytes > 0),
  'recentAttempts', (select count(*) from recent)
) as usage`;

type SqlUsage = Omit<UsageSnapshot, 'storageBytes' | 'unreachableStills' | 'unreachableStillBytes' | 'orphanVideoBytes' | 'staleReferenceStills'>;

/** Combines the SQL counters with the storage inventory's reachability. */
export function buildSnapshot(sql: SqlUsage, dead: ReturnType<typeof deadObjects>, staleReferenceStillCount = 0): UsageSnapshot {
  const numeric = Object.fromEntries(Object.entries(sql).map(([key, value]) => [key, typeof value === 'object' || value === null ? value : Number(value)])) as unknown as SqlUsage;
  return {
    ...numeric,
    storageBytes: Object.values(numeric.storageByBucket).reduce((sum, bucket) => sum + Number(bucket.bytes), 0),
    unreachableStills: dead.stills.length,
    unreachableStillBytes: dead.stills.reduce((sum, still) => sum + still.bytes, 0),
    orphanVideoBytes: dead.videos.reduce((sum, video) => sum + video.bytes, 0),
    staleReferenceStills: staleReferenceStillCount,
  };
}

async function main(): Promise<void> {
  const inventory = loadStorageInventory();
  const snapshot = buildSnapshot(queryLinked<{ usage: SqlUsage }>(USAGE_SQL)[0]!.usage, deadObjects(inventory), staleReferenceStills(inventory).length);
  const findings = evaluateUsage(snapshot);

  for (const finding of findings) {
    console.log(`${finding.ok ? 'OK  ' : 'OVER'} ${finding.check.padEnd(44)} ${finding.value.padStart(10)}  budget ${finding.budget}`);
  }
  console.log('\nFor context:');
  for (const [bucket, { objects, bytes }] of Object.entries(snapshot.storageByBucket)) {
    console.log(`  bucket ${bucket}: ${objects} objects, ${mb(Number(bytes))}`);
  }
  console.log(`  pose_extractions: ${mb(snapshot.poseExtractionsBytes)} of ${mb(snapshot.databaseBytes)} database`
    + (snapshot.recentAttemptLandmarkBytes === null ? '' : `; newest ${snapshot.recentAttempts} attempts average ${kb(snapshot.recentAttemptLandmarkBytes)} of landmarks`)
    + (snapshot.recentAttemptStillBytes === null ? '' : ` and ${kb(snapshot.recentAttemptStillBytes)} of stills`));
  console.log(`  auth users: ${snapshot.authUsers} (${snapshot.authUsersWithoutAttempts} with no attempts); evaluate_jobs archive: ${snapshot.queueArchiveRows} rows`);
  console.log('  egress is not visible from SQL - check Organization -> Usage in the dashboard.');

  const over = findings.filter((finding) => !finding.ok);
  if (over.length > 0) {
    console.error(`\n${over.length} budget(s) exceeded - see docs/DEPLOYMENT.md § Cost and growth. Dead storage: npm run prune-storage --workspace scripts`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
