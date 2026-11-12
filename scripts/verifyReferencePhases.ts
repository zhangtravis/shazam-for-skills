// Recomputes every reference clip's phases from its STORED landmarks (or, for
// a server-tracked row, its stored tracks with their object tracks) and
// compares phases AND measured metrics against stored calibration. READ-ONLY: it
// writes nothing, to the database or anywhere else.
//
//   npm run verify-reference-phases --workspace scripts
//
// Why this exists. Phase detection feeds reference-band calibration, and
// docs/ARCHITECTURE.md's rule is that a tolerance band is only meaningful if
// both numbers came from the same instrument. So any change to phase
// detection has to answer one question before it ships: did a reference
// clip's phase index move? Fixture tests cannot answer it. The fixtures in
// pipeline/test/fixtures/ are NOT the reference extractions - they came from
// a different extraction path, and on 2026-09-11 a change that moved nothing
// on all eleven fixtures moved seven of the sixteen real reference clips,
// because on-device iOS landmarks are noisier and hit a boundary artifact the
// fixtures never triggered. Landmarks are raw instrument output and never
// change, so this recomputation needs no device, no simulator and no
// re-extraction - just database credentials (scripts/.env).
//
// Two different discrepancies show up in the output, and they mean different
// things:
//   - recomputed vs recomputed (run this before and after your change) is the
//     effect of YOUR change, and is what decides whether bands need rebuilding.
//   - recomputed vs stored is DRIFT: the stored key_frames were written by
//     whatever code ran at ingest time. Drift here is expected and pre-existing;
//     it is flagged, not corrected, because correcting it is a write to
//     production reference data and a deliberate decision, not a side effect of
//     running a report.
import 'dotenv/config';
import type { FrameLandmarks, SkillDefinition } from 'pipeline';
import { loadSkill, listSkillIds } from 'skill-registry';
import { SupabaseStore } from 'supabase-client';
import { diskLandmarksCache } from './landmarksCache';
import { referenceChanges } from './referenceDrift';
import { analyzeStoredReference } from './referenceTracksAnalysis';

type Phases = Record<string, number>;

/** Phases sharing a frame with another phase - the anchor-collapse symptom.
 *  Not always a bug: docs/PIPELINE.md §6.4 documents motions with no distinct
 *  static dip, where setup === dip is the correct reading. */
function collapsed(phases: Phases): string[] {
  const byFrame = new Map<number, string[]>();
  for (const [name, frame] of Object.entries(phases)) {
    byFrame.set(frame, [...(byFrame.get(frame) ?? []), name]);
  }
  return [...byFrame.entries()].filter(([, names]) => names.length > 1).map(([f, n]) => `${n.join('==')}@${f}`);
}

/** `--allow-drift a,b` exempts named skills from `--fail-on-drift`, for a skill
 * whose references are knowingly awaiting re-curation. Every other skill still
 * fails. An unknown id is an error, so a typo cannot silently exempt nothing. */
export function allowedDriftSkills(argv: string[], knownSkills: string[]): Set<string> {
  const index = argv.indexOf('--allow-drift');
  if (index === -1) return new Set();
  const skills = (argv[index + 1] ?? '').split(',').map((skill) => skill.trim()).filter(Boolean);
  const unknown = skills.filter((skill) => !knownSkills.includes(skill));
  if (skills.length === 0 || unknown.length > 0) throw new Error(`--allow-drift needs known skill ids; unknown: ${unknown.join(', ') || '(none given)'}`);
  return new Set(skills);
}

type StoredReference = { landmarks: FrameLandmarks[]; tracks_path?: string | null; key_frames: Phases | null; features: unknown };

/** One stored reference row recomputed and compared with what is stored, or
 * the reason it cannot be: an error is blocking drift, never a skip.
 *
 * Through analyzeStoredReference, the same helper reanalyze-references and
 * track-references use: a server-tracked row is re-derived from its stored
 * tracks WITH their object tracks. Body-only re-analysis would move every
 * ball-measured tennis contact and fail this deploy gate on correct data. A
 * tracked row whose tracks cannot be read fails; it never falls back to
 * body-only landmarks. */
export async function recomputeReference(
  r: StoredReference,
  skill: SkillDefinition,
  store: Pick<SupabaseStore, 'downloadTracks'>,
): Promise<{ phases: Phases; moved: string[]; collapses: string[] } | { error: string }> {
  if (!r.tracks_path && (!Array.isArray(r.landmarks) || r.landmarks.length === 0)) return { error: 'NO LANDMARKS - cannot recompute' };
  let analysis: Awaited<ReturnType<typeof analyzeStoredReference>>;
  try {
    analysis = await analyzeStoredReference(r, skill, store);
  } catch (e) {
    return { error: `ERROR ${(e as Error).message.slice(0, 90)}` };
  }
  return { phases: analysis.phases, moved: referenceChanges(analysis, r), collapses: collapsed(analysis.phases) };
}

async function main() {
  const store = new SupabaseStore('service', { landmarksCache: diskLandmarksCache() });
  const allowDrift = allowedDriftSkills(process.argv, listSkillIds());
  let drifted = 0;
  let blockingDrift = 0;
  let total = 0;

  for (const skillId of listSkillIds()) {
    const skill = loadSkill(skillId);
    const rows = await store.getLatestPoseExtractionsForSkill(skillId as never, 'reference');
    console.log(`\n### ${skillId} - ${rows.length} reference extraction(s)`);

    for (const row of rows) {
      const r = row as unknown as StoredReference & { clip?: { label?: string; id?: string } };
      const label = r.clip?.label ?? r.clip?.id ?? (row as { id: string }).id;
      total++;

      const result = await recomputeReference(r, skill, store);
      if ('error' in result) {
        console.log(`  ${String(label).padEnd(32)} ${result.error}`);
        blockingDrift++;
        continue;
      }

      const { phases, moved, collapses } = result;
      if (moved.length > 0) {
        drifted++;
        if (!allowDrift.has(skillId)) blockingDrift++;
      }
      console.log(
        `  ${String(label).padEnd(32)} ${JSON.stringify(phases)}` +
          (moved.length > 0 ? `\n      drift vs stored: ${moved.join(', ')}` : '') +
          (collapses.length > 0 ? `\n      sharing a frame: ${collapses.join(', ')}` : ''),
      );
    }
  }

  console.log(`\n${drifted}/${total} reference extraction(s) recompute to different phases or metrics than are stored.`);
  // `--fail-on-drift` is the deploy gate (scripts/deployHosted.ts): shipping
  // phase-detection code whose reference bands were built from different
  // phases scores every live attempt against the wrong instrument.
  if (allowDrift.size > 0) console.log(`Drift allowed for: ${[...allowDrift].join(', ')}; ${blockingDrift} drifted extraction(s) elsewhere.`);
  if (process.argv.includes('--fail-on-drift') && blockingDrift > 0) {
    console.error('Drift found: run `reanalyze-references --apply` and `rebuild-band` per skill before deploying this code.');
    return 1;
  }
  console.log('Drift is a report, not an error - exits 0 unless --fail-on-drift. See the header comment.');
  return 0;
}

if (process.argv[1] && /verifyReferencePhases\.ts$/.test(process.argv[1])) {
  main().then((code) => process.exit(code)).catch((e) => { console.error(e); process.exit(1); });
}
