// Reference-clip pose extraction: runs once per skill (or whenever
// re-extraction is warranted - see below), offline, no latency pressure
// (contrast with the app's on-device live-attempt extraction - see
// docs/ARCHITECTURE.md "Two extraction runtimes, one shared math layer").
// Drives a headless browser running @mediapipe/tasks-vision's Pose
// Landmarker over each reference clip (see extract.html), then hands the
// raw landmarks to `pipeline` for every downstream computation - shooting
// side, features, phases, metrics. No angle/phase/diff math lives in this
// file; it's all imported from the shared package.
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
// Requires the static server running (`npm run server`),
// SUPABASE_URL/SUPABASE_SECRET_KEY in scripts/.env, and the clips already
// registered via `npm run seed-references`.
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Page } from 'playwright';
import { analyzeReferenceClip, buildToleranceProfile, type FrameLandmarks, type LateralityConfig } from 'pipeline';
import { SupabaseStore } from 'supabase-client';
import { probeVideo } from './probeVideo';

const PORT = process.env.EXTRACT_SERVER_PORT || 8934;
const BASE_URL = `http://localhost:${PORT}`;
const SKILL_ID = process.argv[2] || 'basketball-free-throw';
const DOWNLOADS_DIR = 'downloads';
const HERE = path.dirname(fileURLToPath(import.meta.url));

const skillEntry = JSON.parse(fs.readFileSync(path.join(HERE, '..', 'content', 'skills.json'), 'utf8')) as {
  id: string;
  laterality: LateralityConfig;
};

interface RawExtractResult {
  results: Array<{ frameIdx: number; timestampMs: number; detected?: boolean; image?: number[][]; world?: number[][] }>;
}

async function extractClipLandmarks(page: Page, label: string, fps: number, frameCount: number): Promise<FrameLandmarks[]> {
  const raw = (await page.evaluate(
    async ({ url, fps, frameCount }) => (window as any).extractLandmarks(url, fps, frameCount),
    { url: `${BASE_URL}/scripts/downloads/${label}.mp4`, fps, frameCount },
  )) as RawExtractResult;
  return raw.results.map((r) => ({
    frameIdx: r.frameIdx,
    timestampMs: r.timestampMs,
    detected: !!r.detected,
    image: r.image as FrameLandmarks['image'],
    world: r.world as FrameLandmarks['world'],
  }));
}

async function main() {
  const store = new SupabaseStore('service');

  const clipRows = await store.getVideoClips(SKILL_ID, 'reference');
  if (clipRows.length === 0) {
    throw new Error(`No reference video_clips rows for skill "${SKILL_ID}" - run "npm run seed-references" first.`);
  }

  const browser = await chromium.launch();
  const page = await browser.newPage();
  page.on('pageerror', (err) => console.error('  [page error]', err));
  await page.goto(`${BASE_URL}/scripts/extract.html`);
  await page.waitForFunction(() => (window as any).pageReady === true);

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
    const frames = await extractClipLandmarks(page, clipRow.label!, probe.fps, probe.frameCount);
    const detectedCount = frames.filter((f) => f.detected).length;
    console.log(`  ${detectedCount}/${frames.length} detected, ${((Date.now() - t0) / 1000).toFixed(1)}s`);

    const analysis = analyzeReferenceClip(frames, skillEntry.laterality);
    console.log(`  side=${analysis.side} phases=${JSON.stringify(analysis.phases)} yaw=${analysis.canonicalYawDegrees.toFixed(1)}deg`);
    console.log(`  metrics=${JSON.stringify(analysis.metrics)}`);
    console.log(`  lateralityConfident=${analysis.lateralityConfident} marginRatio=${analysis.lateralityMarginRatio.toFixed(4)}`);

    // Every clip still gets its own pose_extractions row - that's raw
    // per-clip history, useful regardless of confidence. But only a
    // confident clip's metrics go into the pooled tolerance profile below:
    // an unconfident `side` pick means `analysis.metrics` may be measuring
    // the wrong arm entirely, and pooling that in would quietly widen (or
    // corrupt) the band for every future attempt diffed against it. See
    // `analyzeReferenceClip.ts`'s doc comment and docs/PIPELINE.md §4.2.
    if (!analysis.lateralityConfident) {
      console.warn(`  SKIPPING from reference band: laterality margin (${(analysis.lateralityMarginRatio * 100).toFixed(2)}%) too thin to trust "${analysis.side}" as the shooting arm.`);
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
  await browser.close();

  if (allMetrics.length === 0) {
    throw new Error('No clips were extracted with confident laterality - nothing to aggregate into a reference_bands row.');
  }

  const skipped = extractionIds.length - confidentExtractionIds.length;
  if (skipped > 0) {
    console.warn(`\n${skipped} of ${extractionIds.length} clip(s) excluded from the reference band on laterality confidence - see SKIPPING lines above.`);
  }

  const profile = buildToleranceProfile(allMetrics);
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
