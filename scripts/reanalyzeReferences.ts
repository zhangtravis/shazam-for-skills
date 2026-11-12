// Re-derives every reference extraction's phases and metrics from its own
// STORED landmarks, and writes them back. DRY RUN BY DEFAULT.
//
//   npm run reanalyze-references --workspace scripts              # report only, writes nothing
//   npm run reanalyze-references --workspace scripts -- --apply   # writes
//   npm run reanalyze-references --workspace scripts -- --apply --skill golf-iron-swing
//
// After applying, rebuild each affected skill's band:
//   npm run rebuild-band --workspace scripts -- <skillId>
//
// WHY THIS EXISTS
//
// A tolerance band is only meaningful if both numbers came from the same
// instrument (docs/ARCHITECTURE.md). Landmarks are raw instrument output and
// never change, but everything derived from them - phases, then the metrics
// sampled AT those phases - comes from code that does. Whenever phase
// detection or feature extraction changes, stored reference rows keep numbers
// no current code would produce, and bands built from them are calibrated to
// an instrument that no longer exists.
//
// `npm run rebuild-band` cannot fix that on its own, and this is the trap worth
// naming: `reference-bands/src/rebuildBand.ts` maps
// `contributing.map((e) => e.features as ContractMetrics)` - it re-derives
// laterality confidence from landmarks but takes the METRICS from the stored
// column, which were computed under the old phase indices. So the order is
// always: re-analyse first (this script), rebuild second.
//
// Re-analysis needs no device, no simulator, no Xcode and no re-extraction -
// only database credentials in scripts/.env.
//
// SCOPE: reference clips only. Attempt extractions are deliberately NOT
// re-analysed, the same way old `coach_output` rows keep their legacy shape.
// An old attempt keeps the numbers the athlete was actually shown; silently
// restating someone's past feedback is worse than leaving it historical.
import 'dotenv/config';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FrameLandmarks, Phases } from 'pipeline';
import { loadSkill, listSkillIds } from 'skill-registry';
import { SupabaseStore } from 'supabase-client';
import { diskLandmarksCache } from './landmarksCache';
import { analyzeStoredReference, changedSeekTimes } from './referenceTracksAnalysis';
import { changedMetrics, changedPhases } from './referenceDrift';

const APPLY = process.argv.includes('--apply');
const skillFlag = process.argv.indexOf('--skill');
const ONLY_SKILL = skillFlag === -1 ? undefined : process.argv[skillFlag + 1];

/** What one row looked like before this script touched it - enough to put it
 *  back by hand. `landmarks` is excluded on purpose: it is never written, and
 *  including it would make the backup hundreds of megabytes. */
interface RowBackup {
  id: string;
  label: string;
  key_frames: unknown;
  features: unknown;
  shooting_side: unknown;
  fps: unknown;
  canonical_yaw_degrees: unknown;
  phase_seek_ms: unknown;
}

/**
 * Writes the pre-change state of every row about to be modified, BEFORE the
 * first write, and returns the path.
 *
 * An UPDATE is not versioned - the old derived numbers are gone the moment it
 * lands, and they cannot be recomputed, because recomputing is precisely what
 * changed them. Landmarks make the ANALYSIS reproducible; nothing makes the
 * previous analysis reproducible once the code that produced it has moved on.
 * So the backup is the only way back, and it is written to
 * scripts/output/ (gitignored) rather than printed, because a terminal
 * scrollback is not a rollback plan.
 */
function writeBackup(rows: RowBackup[]): string {
  const dir = join(process.cwd(), 'output');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `reanalyze-backup-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  writeFileSync(path, JSON.stringify(rows, null, 2));
  return path;
}

async function main() {
  const store = new SupabaseStore('service', { landmarksCache: diskLandmarksCache() });
  const skillIds = ONLY_SKILL ? [ONLY_SKILL] : listSkillIds();
  const skillsNeedingRebuild = new Set<string>();
  // Collected across every skill, then written ONCE before the first update -
  // a per-row backup written as we go would leave a partial file if the run
  // died halfway, which is the exact moment it is needed.
  const pending: Array<{ backup: RowBackup; id: string; analysis: Awaited<ReturnType<typeof analyzeStoredReference>> }> = [];
  let examined = 0;
  let changed = 0;
  let changedPhaseRows = 0;
  let written = 0;

  for (const skillId of skillIds) {
    const skill = loadSkill(skillId);
    const rows = await store.getLatestPoseExtractionsForSkill(skillId as never, 'reference');
    console.log(`\n### ${skillId} - ${rows.length} reference extraction(s)`);

    for (const row of rows) {
      const r = row as unknown as {
        id: string; phase_seek_ms?: Record<string, number> | null; tracks_path?: string | null; landmarks: FrameLandmarks[]; key_frames: Phases | null; features: unknown;
        shooting_side: unknown; fps: unknown; canonical_yaw_degrees: unknown;
        clip?: { label?: string; id?: string };
      };
      const label = r.clip?.label ?? r.clip?.id ?? r.id;
      examined++;

      // Loud rather than skipped: a reference row without landmarks cannot be
      // re-derived at all, which is a data problem worth seeing, not a no-op.
      if (!r.tracks_path && (!Array.isArray(r.landmarks) || r.landmarks.length === 0)) {
        console.log(`  ${String(label).padEnd(32)} NO LANDMARKS - cannot re-analyse, left untouched`);
        continue;
      }

      const analysis = await analyzeStoredReference(r, skill, store);
      const phaseDiff = changedPhases(analysis.phases, r.key_frames);
      const metricDiff = changedMetrics(analysis.metrics as Record<string, unknown>, r.features);
      const seekDiff = changedSeekTimes(analysis.phaseSeekMs, r.phase_seek_ms);
      if (phaseDiff.length === 0 && metricDiff.length === 0 && seekDiff.length === 0) {
        console.log(`  ${String(label).padEnd(32)} unchanged`);
        continue;
      }

      changed++;
      if (phaseDiff.length > 0) changedPhaseRows++;
      skillsNeedingRebuild.add(skillId);
      // Phases and metrics are reported separately because they mean different
      // things: a moved phase is the detector disagreeing with what is stored,
      // while a changed metric set is usually a skill file declaring something
      // new at a phase that did not move.
      const summary = [
        phaseDiff.length > 0 ? phaseDiff.join(', ') : null,
        metricDiff.length > 0 ? `metrics: ${metricDiff.join(', ')}` : null,
        seekDiff.length > 0 ? `seek times: ${seekDiff.join(', ')}` : null,
      ].filter(Boolean).join('   ');
      console.log(`  ${String(label).padEnd(32)} ${summary}${analysis.lateralityConfident ? '' : '   [laterality NOT confident]'}`);

      if (APPLY) {
        pending.push({
          id: r.id,
          analysis,
          backup: {
            id: r.id,
            label: String(label),
            key_frames: r.key_frames,
            features: r.features,
            shooting_side: r.shooting_side,
            fps: r.fps,
            canonical_yaw_degrees: r.canonical_yaw_degrees,
            phase_seek_ms: r.phase_seek_ms ?? null,
          },
        });
      }
    }
  }

  console.log(
    `\n${changed}/${examined} reference extraction(s) re-derive differently than stored ` +
      `(${changedPhaseRows} with moved phases, ${changed - changedPhaseRows} with the same phases but different metrics or seek times).`,
  );
  if (!APPLY) {
    console.log('DRY RUN - nothing was written. Re-run with --apply to write.');
    return;
  }

  if (pending.length === 0) {
    console.log('Nothing to write.');
    return;
  }

  const backupPath = writeBackup(pending.map((p) => p.backup));
  console.log(`\nBacked up ${pending.length} row(s) BEFORE writing: ${backupPath}`);

  for (const { id, analysis } of pending) {
    await store.updatePoseExtractionAnalysis(id, {
      keyFrames: analysis.phases,
      features: analysis.metrics,
      shootingSide: analysis.side,
      fps: analysis.fps,
      canonicalYawDegrees: analysis.canonicalYawDegrees,
      phaseSeekMs: analysis.phaseSeekMs,
    });
    written++;
  }
  console.log(`Wrote ${written} row(s). Landmarks were not touched on any of them.`);
  if (skillsNeedingRebuild.size > 0) {
    console.log('\nNow rebuild the affected bands - the metrics above are stale until you do:');
    for (const id of skillsNeedingRebuild) console.log(`  npm run rebuild-band --workspace scripts -- ${id}`);
    console.log('\nAnd re-render their reference stills - they still show the old key frames (verify-reference-stills catches this):');
    for (const id of skillsNeedingRebuild) console.log(`  npm run download-references --workspace scripts -- ${id} && npm run render-frames --workspace scripts -- ${id}`);
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
