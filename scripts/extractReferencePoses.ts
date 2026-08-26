// Reference-clip pose extraction: runs once per skill (or whenever
// re-extraction is warranted - see below), offline, no latency pressure
// (contrast with the app's on-device live-attempt extraction - see
// docs/ARCHITECTURE.md "Two extraction runtimes, one shared math layer").
// Extracts each reference clip through scripts/pythonExtraction.ts - the
// SAME entrypoint user attempts go through (#38) - then hands the raw
// landmarks to `pipeline` for every downstream computation - shooting side,
// features, phases, metrics. No angle/phase/diff math lives in this file;
// it's all imported from the shared package.
//
// Inserts one NEW `pose_extractions` row per clip every run - re-running
// this script (e.g. after improving the pose model or feature logic)
// layers a fresh extraction on top of the old one rather than overwriting
// it, preserving extraction history (see supabase/migrations/0001_schema.sql).
// Then aggregates the MOST RECENT extraction per reference clip into a
// single `reference_bands` row for the skill - one row per skill, not one
// per camera angle (see docs/ARCHITECTURE.md's "Known limitation" note on
// pooling clips from every camera angle together).
//
// Requires SUPABASE_URL/SUPABASE_SECRET_KEY in scripts/.env, the Python
// extractor installed (see extractor/README.md), and the clips already
// registered via `npm run seed-references`.
//
// NOTE: this writes the same UNIQUE(skill) reference_bands row that
// scripts/ingestReferences.ts writes, but pools every reference clip with a
// confident laterality pick regardless of `video_clips.source` - including
// the pre-0007 clips ADR 0011 says "cannot define correct form". Prefer
// `npm run ingest-references`, which filters to source='synthetic' via
// rebuildReferenceBand. See the retire-or-guard note on issue #38.
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import {
  analyzeReferenceClip, buildToleranceProfile, type LateralityConfig, type MetricToleranceProfile,
  describeMargin,
} from 'pipeline';
import { loadSkill } from 'skill-registry';
import { SupabaseStore } from 'supabase-client';
import { probeVideo } from './probeVideo';
import { extractClipLandmarks } from './pythonExtraction';

const SKILL_ID = process.argv[2] || 'basketball-free-throw';
const DOWNLOADS_DIR = 'downloads';

// Task 7 (#11 R6/content/skills.json migration): loadSkill replaces the old
// content/skills.json read. `metricTolerances` is derived from
// skill.metrics below (same derivation as scripts/ingestReferencesIOS.ts's
// identical comment) since the new per-skill file inlines tolerance per
// metric instead of a separate top-level block.
const skillEntry = loadSkill(SKILL_ID);
const metricTolerances: MetricToleranceProfile = Object.fromEntries(
  skillEntry.metrics.map((m) => [m.name, m.tolerance]),
);

async function main() {
  const store = new SupabaseStore('service');

  const clipRows = await store.getVideoClips(SKILL_ID, 'reference');
  if (clipRows.length === 0) {
    throw new Error(`No reference video_clips rows for skill "${SKILL_ID}" - run "npm run seed-references" first.`);
  }


  // All extraction ids (every clip, confident or not - each still gets a
  // pose_extractions row). Only the confident subset feeds the pooled band.
  const extractionIds: string[] = [];
  const confidentExtractionIds: string[] = [];
  const allMetrics = [];

  for (const clipRow of clipRows) {
    const filePath = path.join(DOWNLOADS_DIR, `${clipRow.label}.mp4`);
    if (!fs.existsSync(filePath)) {
      console.warn(`skip ${clipRow.label}: ${filePath} not found locally - run "npm run download-references" first.`);
      continue;
    }

    const probe = await probeVideo(filePath);
    console.log(`${clipRow.label}: ${probe.width}x${probe.height}, ${probe.frameCount} frames @ ${probe.fps}fps`);

    const t0 = Date.now();
    const { frames } = await extractClipLandmarks(filePath, { fps: probe.fps });
    const detectedCount = frames.filter((f) => f.detected).length;
    console.log(`  ${detectedCount}/${frames.length} detected, ${((Date.now() - t0) / 1000).toFixed(1)}s`);

    const analysis = analyzeReferenceClip(frames, skillEntry.laterality as LateralityConfig, skillEntry);
    console.log(`  side=${analysis.side} phases=${JSON.stringify(analysis.phases)} yaw=${analysis.canonicalYawDegrees.toFixed(1)}deg`);
    console.log(`  metrics=${JSON.stringify(analysis.metrics)}`);
    console.log(`  lateralityConfident=${analysis.lateralityConfident} ${describeMargin(analysis.lateralityMargin)}`);

    // Every clip still gets its own pose_extractions row - that's raw
    // per-clip history, useful regardless of confidence. But only a
    // confident clip's metrics go into the pooled tolerance profile below:
    // an unconfident `side` pick means `analysis.metrics` may be measuring
    // the wrong arm entirely, and pooling that in would quietly widen (or
    // corrupt) the band for every future attempt diffed against it. See
    // `analyzeReferenceClip.ts`'s doc comment and docs/PIPELINE.md §4.2.
    if (!analysis.lateralityConfident) {
      console.warn(`  SKIPPING from reference band: laterality ${describeMargin(analysis.lateralityMargin)} - too thin to trust "${analysis.side}" as the shooting arm.`);
    }

    const extraction = await store.createPoseExtraction({
      clipId: clipRow.id,
      fps: analysis.fps,
      canonicalYawDegrees: analysis.canonicalYawDegrees,
      shootingSide: analysis.side,
      keyFrames: analysis.phases,
      features: analysis.metrics,
      landmarks: frames,
    });
    console.log(`  wrote pose_extractions.id=${extraction.id}`);

    extractionIds.push(extraction.id);
    if (analysis.lateralityConfident) {
      confidentExtractionIds.push(extraction.id);
      allMetrics.push(analysis.metrics);
    }
  }

  if (allMetrics.length === 0) {
    throw new Error('No clips were extracted with confident laterality - nothing to aggregate into a reference_bands row.');
  }

  const skipped = extractionIds.length - confidentExtractionIds.length;
  if (skipped > 0) {
    console.warn(`\n${skipped} of ${extractionIds.length} clip(s) excluded from the reference band on laterality confidence - see SKIPPING lines above.`);
  }

  const profile = buildToleranceProfile(allMetrics, metricTolerances);
  const band = await store.upsertReferenceBand({ skill: SKILL_ID, metrics: profile, sourceExtractionIds: confidentExtractionIds });
  console.log(`\nwrote reference_bands.id=${band.id} from ${confidentExtractionIds.length} clip(s) (of ${extractionIds.length} extracted)`);

  fs.mkdirSync('output', { recursive: true });
  fs.writeFileSync(path.join('output', `${SKILL_ID}.reference-band.json`), JSON.stringify(profile, null, 2));

  console.log('\nDone.');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
