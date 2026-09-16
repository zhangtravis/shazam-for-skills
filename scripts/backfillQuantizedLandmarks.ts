// Rounds already-stored landmarks to pipeline's LANDMARK_DECIMALS.
// DRY RUN BY DEFAULT.
//
//   npm run backfill-quantized-landmarks --workspace scripts
//   npm run backfill-quantized-landmarks --workspace scripts -- --apply
//   npm run backfill-quantized-landmarks --workspace scripts -- --apply --role reference
//
// Rows written before the quantization change store MediaPipe's 32-bit floats
// as 17-digit doubles: measured 2026-09-15, 68 MB of the 92 MB database, about
// 3x what the same measurement needs. New rows are rounded at every entry
// point; this is the one-time catch-up for the rest.
//
// Every row is checked before it is written: the analysis is re-derived from
// the raw and the rounded landmarks, and a row whose phases, side or validity
// move is REFUSED rather than written. Nothing here re-derives stored metrics;
// this only changes precision.
import 'dotenv/config';
import { analyzeReferenceClip, quantizeLandmarks, type FrameLandmarks, type LateralityConfig } from 'pipeline';
import { listSkillIds, loadSkill } from 'skill-registry';
import { SupabaseStore, type ClipRole } from 'supabase-client';
import { diskLandmarksCache } from './landmarksCache';

export type RowVerdict = 'already-quantized' | 'write' | 'refused';

/** Pure decision for one row: is rounding needed, and does it leave the
 * analysis untouched? `analyze` is injected so this is testable offline. */
export function verdictFor(
  landmarks: FrameLandmarks[],
  analyze: (frames: FrameLandmarks[]) => { side: string; phases: Record<string, number> },
): { verdict: RowVerdict; reason?: string } {
  const quantized = quantizeLandmarks(landmarks);
  if (JSON.stringify(quantized) === JSON.stringify(landmarks)) return { verdict: 'already-quantized' };
  const before = analyze(landmarks);
  const after = analyze(quantized);
  if (before.side !== after.side) return { verdict: 'refused', reason: `side ${before.side} -> ${after.side}` };
  if (JSON.stringify(before.phases) !== JSON.stringify(after.phases)) {
    return { verdict: 'refused', reason: `phases ${JSON.stringify(before.phases)} -> ${JSON.stringify(after.phases)}` };
  }
  return { verdict: 'write' };
}

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  const roleFlag = process.argv.indexOf('--role');
  const onlyRole = roleFlag === -1 ? undefined : (process.argv[roleFlag + 1] as ClipRole);
  const store = new SupabaseStore('service', { landmarksCache: diskLandmarksCache() });
  const tally = { 'already-quantized': 0, write: 0, refused: 0 } as Record<RowVerdict, number>;
  let savedBytes = 0;

  for (const skillId of listSkillIds()) {
    const skill = loadSkill(skillId);
    for (const role of (onlyRole ? [onlyRole] : ['reference', 'attempt']) as ClipRole[]) {
      const rows = await store.getLatestPoseExtractionsForSkill(skillId as never, role);
      for (const row of rows) {
        const landmarks = row.landmarks as FrameLandmarks[];
        if (!Array.isArray(landmarks)) continue;
        const { verdict, reason } = verdictFor(landmarks, (frames) =>
          analyzeReferenceClip(frames, skill.laterality as LateralityConfig, skill) as unknown as { side: string; phases: Record<string, number> });
        tally[verdict]++;
        if (verdict === 'refused') {
          console.warn(`  REFUSED ${skillId}/${role} ${row.id}: ${reason}`);
          continue;
        }
        if (verdict === 'already-quantized') continue;
        savedBytes += JSON.stringify(landmarks).length - JSON.stringify(quantizeLandmarks(landmarks)).length;
        if (apply) await store.quantizeStoredLandmarks(row.id, landmarks);
        console.log(`  ${apply ? 'wrote' : 'would write'} ${skillId}/${role} ${row.id}`);
      }
    }
  }

  console.log(`\n${tally.write} row(s) ${apply ? 'rewritten' : 'to rewrite'}, ${tally['already-quantized']} already rounded, ${tally.refused} refused.`);
  console.log(`~${(savedBytes / 1024 / 1024).toFixed(1)} MB of JSON text ${apply ? 'removed' : 'would be removed'} (stored size shrinks by roughly three times that share).`);
  if (!apply && tally.write > 0) console.log('DRY RUN - nothing was written. Re-run with --apply.');
}

if (process.argv[1] && /backfillQuantizedLandmarks\.ts$/.test(process.argv[1])) {
  main().catch((error) => { console.error(error); process.exitCode = 1; });
}
