// Human-facing report for GitHub issue #37: "which signal should this skill
// declare?" turned from a guess into a measurement. Reuses the exact same
// ground-truth manifest and fixtures `pipeline/test/lateralityDeclarations.test.ts`
// asserts against (single source of truth - no separate copy to drift out
// of sync), just prints instead of asserting. Run before declaring (or
// changing) any skill's `laterality.signal` in content/skills.json.
//
// Usage: npx tsx lateralitySignalReport.ts [skillId]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ALL_SIGNALS, scoreSkillSignals, withMirrors, type FrameLandmarks, type LimbSet, type PositionLandmark, type Side } from 'pipeline';

interface GroundTruthEntry {
  skillId: string;
  limbSet: LimbSet;
  landmark: PositionLandmark;
  clips: Array<{ fixture: string; side: Side }>;
}

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = path.join(HERE, '..', 'pipeline', 'test', 'fixtures');

const groundTruth = JSON.parse(fs.readFileSync(path.join(FIXTURES_DIR, 'laterality-ground-truth.json'), 'utf8')) as GroundTruthEntry[];

function loadFixture(filename: string): FrameLandmarks[] {
  return JSON.parse(fs.readFileSync(path.join(FIXTURES_DIR, filename), 'utf8')) as FrameLandmarks[];
}

const filterSkillId = process.argv[2];

for (const entry of groundTruth) {
  if (filterSkillId && entry.skillId !== filterSkillId) continue;

  console.log(`\n${'='.repeat(70)}\n${entry.skillId}  (limbSet=${entry.limbSet}, landmark=${entry.landmark})\n${'='.repeat(70)}`);

  const baseClips = entry.clips.map((c) => ({ label: c.fixture, frames: loadFixture(c.fixture), knownSide: c.side }));
  const clips = withMirrors(baseClips);
  const reports = scoreSkillSignals(clips, { limbSet: entry.limbSet, landmark: entry.landmark });

  for (const signal of ALL_SIGNALS) {
    const r = reports[signal];
    const verdict = r.correctCount === r.totalCount ? 'VALID' : 'NOT VALID';
    const margin = r.correctCount === r.totalCount ? `worst margin ${(r.worstMarginRatio * 100).toFixed(2)}%` : `${r.misses.length} miss(es)`;
    console.log(`\n  ${signal.padEnd(18)} ${r.correctCount}/${r.totalCount} correct  [${verdict}]  ${margin}`);
    for (const miss of r.misses) {
      console.log(`      MISS  ${miss.clipLabel}: expected ${miss.expectedSide}, got ${miss.gotSide} (margin ${(miss.marginRatio * 100).toFixed(2)}%)`);
    }
  }

  const recommended = ALL_SIGNALS.filter((s) => reports[s].correctCount === reports[s].totalCount).sort(
    (a, b) => reports[b].worstMarginRatio - reports[a].worstMarginRatio,
  )[0];
  console.log(`\n  Recommended declaration: ${recommended ?? '(none - no signal is fully correct on these fixtures)'}`);
}

console.log('');
