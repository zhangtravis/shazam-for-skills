// Full analyze-and-persist driver: runs one or more local clips through the
// entire pipeline exactly as a live user attempt would flow, then writes
// the results to Supabase and to organized local artifacts. Useful both as
// a regression check against the reference clips themselves and as the
// model for a future real-upload driver.
//
// Coaching text here is the deterministic fallback (pipeline's
// `fallbackFeedback`) - a real Claude call (a separate `coach` package) is
// a later phase; this script's `diffs` output is exactly what that call
// will eventually consume, unchanged.
//
// Usage:
//   npx tsx analyzeAttempt.ts                      # all reference clips, as attempts
//   npx tsx analyzeAttempt.ts free-throw-right     # one clip
//   npx tsx analyzeAttempt.ts --dry-run            # no DB/storage writes
//
// Requires the static server running (`npm run server`) and
// SUPABASE_URL/SUPABASE_SECRET_KEY in scripts/.env.
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Page } from 'playwright';
import { analyzeAttempt as runAnalyzeAttempt, fallbackFeedback, type FrameLandmarks, type DrillCatalogEntry, type LateralityConfig } from 'pipeline';
import { SupabaseStore, VIDEO_CLIPS_BUCKET, videoClipPath } from 'supabase-client';
import { probeVideo } from './probeVideo';

const PORT = process.env.EXTRACT_SERVER_PORT || 8934;
const BASE_URL = `http://localhost:${PORT}`;
const SKILL_ID = 'basketball-free-throw';
const DRY_RUN = process.argv.includes('--dry-run');
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ARTIFACT_DIR = path.join(HERE, 'output', 'attempts');

const labels = process.argv.slice(2).filter((a) => !a.startsWith('--'));

const skillEntry = JSON.parse(fs.readFileSync(path.join(HERE, '..', 'content', 'skills.json'), 'utf8')) as {
  id: string;
  laterality: LateralityConfig;
  drillCatalog: DrillCatalogEntry[];
};

function fmt(n: unknown, d = 1): string {
  return typeof n === 'number' ? n.toFixed(d) : String(n);
}

async function extractFrames(page: Page, label: string, probe: { fps: number; frameCount: number }): Promise<FrameLandmarks[]> {
  const raw = (await page.evaluate(
    async ({ url, fps, frameCount }) => (window as any).extractLandmarks(url, fps, frameCount),
    { url: `${BASE_URL}/scripts/downloads/${label}.mp4`, fps: probe.fps, frameCount: probe.frameCount },
  )) as { results: Array<{ frameIdx: number; timestampMs: number; detected?: boolean; image?: number[][]; world?: number[][] }> };
  return raw.results.map((r) => ({
    frameIdx: r.frameIdx,
    timestampMs: r.timestampMs,
    detected: !!r.detected,
    image: r.image as FrameLandmarks['image'],
    world: r.world as FrameLandmarks['world'],
  }));
}

/** Resolves fallbackFeedback's drillNames back to full catalog objects. */
function resolveDrills(drillNames: string[]) {
  return drillNames
    .map((name) => skillEntry.drillCatalog.find((d) => d.name === name))
    .filter((d): d is DrillCatalogEntry => !!d)
    .map(({ name, why, how }) => ({ name, why, how }));
}

async function main() {
  const store = new SupabaseStore('service');

  const band = await store.getReferenceBand(SKILL_ID);
  if (!band) throw new Error(`no reference_bands row for skill "${SKILL_ID}" - run "npm run extract-references" first`);
  console.log(`reference band loaded: ${band.source_extraction_ids.length} contributing clip(s)`);

  const clipRows = await store.getVideoClips(SKILL_ID, 'reference');
  const targets = labels.length ? labels : clipRows.map((c) => c.label!).sort();
  console.log(`\nclips to analyze: ${targets.join(', ')}${DRY_RUN ? '  (DRY RUN - no DB/storage writes)' : ''}`);

  fs.mkdirSync(ARTIFACT_DIR, { recursive: true });

  const browser = await chromium.launch();
  const page = await browser.newPage();
  page.on('pageerror', (err) => console.error('  [page error]', err));
  await page.goto(`${BASE_URL}/scripts/extract.html`);
  await page.waitForFunction(() => (window as any).pageReady === true);

  const summaries: Array<Record<string, unknown>> = [];

  for (const label of targets) {
    console.log(`\n${'='.repeat(70)}\n${label}\n${'='.repeat(70)}`);
    const filePath = path.join('downloads', `${label}.mp4`);
    if (!fs.existsSync(filePath)) {
      console.warn(`  skip: ${filePath} not found`);
      continue;
    }

    const probe = await probeVideo(filePath);
    const t0 = Date.now();
    const frames = await extractFrames(page, label, probe);
    const detected = frames.filter((f) => f.detected).length;
    console.log(`  landmarks: ${detected}/${frames.length} detected (${((Date.now() - t0) / 1000).toFixed(1)}s)`);

    const result = runAnalyzeAttempt(frames, band.metrics, skillEntry.laterality);
    if (!result.valid) {
      console.error(`  INVALID ATTEMPT: ${result.validity.failure} - ${result.validity.message}`);
      summaries.push({ label, status: 'invalid', failure: result.validity.failure });
      continue;
    }

    console.log(`  shooting side: ${result.side}`);
    console.log(`  phases: ${JSON.stringify(result.phases)}`);
    console.log(`  canonical yaw: ${result.canonicalYawDegrees.toFixed(1)}deg`);
    for (const [name, d] of Object.entries(result.diffs)) {
      console.log(
        `    ${name.padEnd(22)} user=${fmt(d.userValue, 2).padStart(7)}  ref=${fmt(d.referenceMean, 2).padStart(7)} [${fmt(d.referenceRange[0], 2)}, ${fmt(d.referenceRange[1], 2)}]  ${d.inBand ? 'in band' : 'OUT OF BAND'}`,
      );
    }

    const feedback = fallbackFeedback(result.diffs, skillEntry.drillCatalog);
    const drills = resolveDrills(feedback.drillNames);
    console.log(`  feedback (source=${feedback.source}): ${feedback.overallFeedback}`);

    let clipId: string | null = null;
    let extractionId: string | null = null;
    let evaluationId: string | null = null;
    let persistError: string | null = null;
    if (!DRY_RUN) {
      try {
        const previous = await store.getLatestAttemptEvaluationForSkill(SKILL_ID);

        const storagePath = videoClipPath(SKILL_ID, 'attempt', `${label}-${Date.now()}.mp4`);
        await store.uploadObject(VIDEO_CLIPS_BUCKET, storagePath, fs.readFileSync(filePath), 'video/mp4');
        const clip = await store.createVideoClip({ skill: SKILL_ID, role: 'attempt', storagePath });
        clipId = clip.id;

        const extraction = await store.createPoseExtraction({
          clipId: clip.id,
          fps: result.fps,
          canonicalYawDegrees: result.canonicalYawDegrees,
          shootingSide: result.side,
          keyFrames: result.phases,
          features: result.metrics,
          landmarks: frames,
        });
        extractionId = extraction.id;

        const evaluation = await store.createAttemptEvaluation({
          poseExtractionId: extraction.id,
          referenceBandId: band.id,
          previousEvaluationId: previous?.id ?? null,
          diffs: result.diffs,
          coachOutput: feedback,
          feedbackText: feedback.overallFeedback,
        });
        evaluationId = evaluation.id;
        console.log(`  persisted: video_clips.id=${clipId} pose_extractions.id=${extractionId} attempt_evaluations.id=${evaluationId}`);
      } catch (e) {
        persistError = e instanceof Error ? e.message : String(e);
        console.error(`  PERSIST FAILED: ${persistError}`);
      }
    } else {
      console.log('  persisted: skipped (--dry-run)');
    }

    const artifact = {
      clip: label,
      clipId,
      extractionId,
      evaluationId,
      persistError,
      skill: SKILL_ID,
      probe,
      detectionRate: detected / frames.length,
      shootingSide: result.side,
      phases: result.phases,
      metrics: result.metrics,
      canonicalYawDegrees: result.canonicalYawDegrees,
      diffs: result.diffs,
      feedback: { ...feedback, drills },
    };
    const artifactPath = path.join(ARTIFACT_DIR, `${label}.json`);
    fs.writeFileSync(artifactPath, JSON.stringify(artifact, null, 2));
    console.log(`  artifact: ${path.relative(HERE, artifactPath)}`);

    summaries.push({ label, status: 'ok', evaluationId });
  }

  await browser.close();

  console.log(`\n${'='.repeat(70)}\nSUMMARY\n${'='.repeat(70)}`);
  for (const s of summaries) {
    if (s.status !== 'ok') {
      console.log(`  ${String(s.label).padEnd(20)} INVALID (${s.failure})`);
      continue;
    }
    console.log(`  ${String(s.label).padEnd(20)} attempt_evaluations.id=${s.evaluationId ?? 'dry-run'}`);
  }
  console.log(`\nartifacts: ${path.relative(process.cwd(), ARTIFACT_DIR)}/`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
