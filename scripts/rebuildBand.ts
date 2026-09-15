// Re-derives a skill's tolerance band from the pose_extractions already in
// the database. Ingests nothing.
//
//   npm run rebuild-band [skillId] [--source <source>]
//
// Exists because `ingest-references` cannot do this on its own: it returns
// early when the inbox is empty (ingestReferences.ts's "Nothing to ingest"
// path), which is exactly the situation you are in whenever you want to
// rebuild WITHOUT adding clips - after changing the band formula, after
// editing a metric's tolerance in content/skills/<id>.json, or after deleting a bad
// extraction. Before this script that combination had no entry point at all,
// and the live band silently kept whatever shape the code had when it was
// last written.
//
// Re-derivation, never accumulation: the band is a pure function of the
// stored extractions (see reference-bands/src/rebuildBand.ts), so this is
// idempotent and safe to re-run. Deleting a bad clip's extraction row and
// re-running is the complete fix.
import 'dotenv/config';
import type { LateralityConfig, MetricToleranceProfile } from 'pipeline';
import { loadSkill } from 'skill-registry';
import { rebuildReferenceBand } from 'reference-bands';
import { SupabaseStore, type ClipSource } from 'supabase-client';
import { diskLandmarksCache } from './landmarksCache';

const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const SKILL_ID = args[0] || 'basketball-free-throw';
const MIN_CLIPS = 5;

// Defaults to 'synthetic', matching ingest-references. That default is the
// one ADR 0011 wants: the 8 clips seeded from scripts/downloads/ carry
// source=null, and ADR 0011 says that footage "cannot define correct form".
// Pass `--source all` deliberately if you want to pool everything anyway.
// Admits clips whose laterality pick is not confident. Deliberately a typed
// flag rather than a default: see RebuildOptions.allowAmbiguousLaterality.
const ALLOW_AMBIGUOUS_LATERALITY = process.argv.includes('--allow-ambiguous-laterality');

const sourceFlagIndex = process.argv.indexOf('--source');
const sourceArg = sourceFlagIndex === -1 ? 'synthetic' : process.argv[sourceFlagIndex + 1];
const source: ClipSource | undefined = sourceArg === 'all' ? undefined : (sourceArg as ClipSource);

async function main() {
  // Task 7 (#11 R6/content/skills.json migration): loadSkill validates the
  // file (phases/signals/fns/strategies/tolerance invariants) and throws its
  // own pointed error for an unknown id, so no Array.isArray/"no entry"
  // check is needed any more. MetricDecl.tolerance is structurally a
  // MetricTolerance ({tolerance, ceiling, min, max?}) - the old skills.json
  // kept these in a separate top-level `metricTolerances` map; the new
  // format inlines one per metric, so this rebuilds that same shape from
  // skill.metrics (same derivation as scripts/ingestReferencesIOS.ts's
  // identical comment).
  const skill = loadSkill(SKILL_ID);
  const tolerances: MetricToleranceProfile = Object.fromEntries(
    skill.metrics.map((m) => [m.name, m.tolerance]),
  );
  const laterality: LateralityConfig = skill.laterality as LateralityConfig;

  const store = new SupabaseStore('service', { landmarksCache: diskLandmarksCache() });
  const result = await rebuildReferenceBand(store, SKILL_ID, {
    source, minClips: MIN_CLIPS, tolerances, laterality,
    referenceView: skill.referenceView,
    allowAmbiguousLaterality: ALLOW_AMBIGUOUS_LATERALITY,
  });

  if (result.admittedAmbiguousLaterality.length > 0) {
    console.warn(
      `\n!! --allow-ambiguous-laterality admitted ${result.admittedAmbiguousLaterality.length} clip(s) whose ` +
        `shooting limb could NOT be confidently identified: ${result.admittedAmbiguousLaterality.join(', ')}.\n` +
        '!! Metrics from those clips may be measured on the wrong limb, so this band is weaker than its\n' +
        '!! clip count suggests. Deliberate compromise only - see issue #9 and #45.',
    );
  }

  if (result.excludedForAmbiguousLaterality.length > 0) {
    console.warn(
      `\n!! ${result.excludedForAmbiguousLaterality.length} clip(s) matched source but excluded on ambiguous ` +
        `laterality (see #9): ${result.excludedForAmbiguousLaterality.join(', ')}.`,
    );
  }

  if (result.excludedForNoMetrics.length > 0) {
    console.warn(
      `\n!! ${result.excludedForNoMetrics.length} clip(s) matched source but contribute no metrics (no complete ` +
        `motion, or filmed from an angle the skill rejects): ${result.excludedForNoMetrics.join(', ')}.`,
    );
  }

  if (result.mixedViewWarning) {
    console.warn(`\n!! ${result.mixedViewWarning}`);
  }

  console.log(
    `reference_bands.id=${result.bandId} rebuilt from ${result.nClips} ` +
      `${source ?? 'any-source'} clip(s):`,
  );
  console.log(`  ${result.labels.join('\n  ')}`);

  // The whole reason to run this is usually to see confidence appear, so
  // print it rather than making the caller go query the row.
  const band = await store.getReferenceBand(SKILL_ID);
  for (const [name, entry] of Object.entries(band?.metrics ?? {})) {
    const b = entry as { range: [number, number]; confidence?: string };
    const width = (b.range[1] - b.range[0]).toFixed(2);
    console.log(`  ${name.padEnd(24)} [${b.range[0].toFixed(2)}, ${b.range[1].toFixed(2)}] width=${width} confidence=${b.confidence ?? 'MISSING'}`);
  }

  if (result.belowFloor) {
    console.warn(
      `\n!! WARNING: band built from ${result.nClips} clip(s), below the floor of ${result.minClips}.\n` +
        `!! Below 3 clips every metric reads confidence='low' by construction - there is not\n` +
        `!! enough spread to estimate one. This band is a smoke-test artifact, NOT a reference.\n` +
        `!! Do not show it to anyone outside the team (ADR 0011).`,
    );
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
