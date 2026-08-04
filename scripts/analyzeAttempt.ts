// Full analyze-and-persist driver: runs one or more local clips through the
// entire pipeline exactly as a live user attempt would flow, then writes
// the results to Supabase and to organized local artifacts. Useful both as
// a regression check against the reference clips themselves and as the
// model for a future real-upload driver.
//
// Coaching is a real Claude call (the `coach` package) when
// ANTHROPIC_API_KEY is set in scripts/.env; otherwise (or on any API
// failure/refusal) `coach` degrades to its own deterministic fallback
// automatically - this script doesn't need to know which happened except
// to log `feedback.source`.
//
// Usage:
//   npx tsx analyzeAttempt.ts                      # all reference clips, as attempts
//   npx tsx analyzeAttempt.ts free-throw-right     # one clip
//   npx tsx analyzeAttempt.ts --dry-run            # no DB/storage writes
//
// Requires the static server running (`npm run server`) and
// SUPABASE_URL/SUPABASE_SECRET_KEY in scripts/.env. ANTHROPIC_API_KEY is
// optional - without it every attempt uses the deterministic fallback.
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from 'playwright';
import { analyzeAttempt as runAnalyzeAttempt, type FrameLandmarks, type LateralityConfig, type Phase } from 'pipeline';
import { generateFeedback, type DrillSpec, type SkillConfig } from 'coach';
import { SupabaseStore, VIDEO_CLIPS_BUCKET, videoClipPath, type AttemptEvaluationRow } from 'supabase-client';
import { probeVideo } from './probeVideo';
import { renderKeyFrameStills } from './renderKeyFrameStills';
import { openExtractionSession, extractClipLandmarks } from './browserExtraction';

const STILLS_WORK_DIR = path.join('output', 'rendered_frames');

const PORT = process.env.EXTRACT_SERVER_PORT || 8934;
const BASE_URL = `http://localhost:${PORT}`;
const SKILL_ID = 'basketball-free-throw';
const DRY_RUN = process.argv.includes('--dry-run');
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ARTIFACT_DIR = path.join(HERE, 'output', 'attempts');

const labels = process.argv.slice(2).filter((a) => !a.startsWith('--'));

const skillEntry = JSON.parse(fs.readFileSync(path.join(HERE, '..', 'content', 'skills.json'), 'utf8')) as {
  id: string;
  name: string;
  instructions: string[];
  laterality: LateralityConfig;
  drillCatalog: DrillSpec[];
};
const skillConfig: SkillConfig = {
  id: skillEntry.id,
  name: skillEntry.name,
  instructions: skillEntry.instructions,
  drills: skillEntry.drillCatalog,
};

function fmt(n: unknown, d = 1): string {
  return typeof n === 'number' ? n.toFixed(d) : String(n);
}

async function extractFrames(page: Page, filePath: string, probe: { fps: number; frameCount: number }): Promise<FrameLandmarks[]> {
  // Serve the file the caller actually resolved, extension included - a real
  // iPhone attempt is ".MOV", and hardcoding ".mp4" here made the browser
  // request a URL that 404s while the local existsSync check had passed.
  const url = `${BASE_URL}/scripts/${filePath.split(path.sep).join('/')}`;
  const results = await extractClipLandmarks(page, url, probe.fps, probe.frameCount);
  return results.map((r) => ({
    frameIdx: r.frameIdx,
    timestampMs: r.timestampMs,
    detected: !!r.detected,
    image: r.image as FrameLandmarks['image'],
    world: r.world as FrameLandmarks['world'],
  }));
}

/** Resolves the coach's drillNames back to full catalog objects. */
function resolveDrills(drillNames: string[]) {
  return drillNames
    .map((name) => skillEntry.drillCatalog.find((d) => d.name === name))
    .filter((d): d is DrillSpec => !!d)
    .map(({ name, why, how }) => ({ name, why, how }));
}

/** Short, grounded flaw descriptions from the previous attempt's own
 * coaching text - only the phases it actually flagged (priorityJoint set),
 * so the model compares against real prior claims rather than a joint-name
 * guess. Null on a first session (no previous evaluation), which is what
 * forces coach's own progressNote to null regardless of what the model
 * writes. */
function derivePriorFlaws(previous: AttemptEvaluationRow | null): string[] | null {
  if (!previous) return null;
  const perPhase = previous.coach_output.perPhaseFeedback as Partial<Record<Phase, { feedback: string; priorityJoint: string | null }>>;
  const flaws = Object.values(perPhase)
    .filter((p): p is { feedback: string; priorityJoint: string } => !!p && p.priorityJoint !== null)
    .map((p) => p.feedback);
  return flaws.length > 0 ? flaws : null;
}

async function main() {
  const store = new SupabaseStore('service');

  const band = await store.getReferenceBand(SKILL_ID);
  if (!band) throw new Error(`no reference_bands row for skill "${SKILL_ID}" - run "npm run extract-references" first`);
  console.log(`reference band loaded: ${band.source_extraction_ids.length} contributing clip(s)`);

  const clipRows = await store.getVideoClips(SKILL_ID, 'reference');
  const targets = labels.length ? labels : clipRows.map((c) => c.label!).sort();
  console.log(`\nclips to analyze: ${targets.join(', ')}${DRY_RUN ? '  (DRY RUN - no DB/storage writes)' : ''}`);
  console.log(process.env.ANTHROPIC_API_KEY ? 'coach: ANTHROPIC_API_KEY set - real Claude calls' : 'coach: no ANTHROPIC_API_KEY - deterministic fallback only');

  fs.mkdirSync(ARTIFACT_DIR, { recursive: true });

  const { browser, page } = await openExtractionSession(BASE_URL);

  const summaries: Array<Record<string, unknown>> = [];

  for (const label of targets) {
    console.log(`\n${'='.repeat(70)}\n${label}\n${'='.repeat(70)}`);
    // Real attempts come off an iPhone as ".MOV" - staticServer.ts already
    // carries a '.mov' MIME entry for exactly this reason, but resolving only
    // ".mp4" here meant a real phone clip was reported as "not found" rather
    // than analyzed. Try each extension the harness can actually serve.
    const filePath = ['.mp4', '.mov', '.MOV', '.MP4']
      .map((ext) => path.join('downloads', `${label}${ext}`))
      .find((candidate) => fs.existsSync(candidate));
    if (!filePath) {
      console.warn(`  skip: downloads/${label}.{mp4,mov} not found`);
      continue;
    }

    const probe = await probeVideo(filePath);
    const t0 = Date.now();
    const frames = await extractFrames(page, filePath, probe);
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

    const previous = await store.getLatestAttemptEvaluationForSkill(SKILL_ID);
    const priorFlaws = derivePriorFlaws(previous);

    const feedback = await generateFeedback({ diff: result.diffs, skill: skillConfig, priorFlaws });
    const drills = resolveDrills(feedback.drillNames);
    console.log(`  feedback (source=${feedback.source}): ${feedback.overallFeedback}`);
    for (const [phase, pf] of Object.entries(feedback.perPhaseFeedback)) {
      console.log(`    ${phase.padEnd(14)} joint=${String(pf?.priorityJoint).padEnd(9)} ${pf?.feedback}`);
    }
    if (feedback.progressNote) console.log(`    progressNote: ${feedback.progressNote}`);

    let clipId: string | null = null;
    let extractionId: string | null = null;
    let evaluationId: string | null = null;
    let persistError: string | null = null;
    if (!DRY_RUN) {
      try {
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

        // Two-pass rendering (docs/PIPELINE.md §11): only now, after coach
        // output exists, can a flaw-callout marker be drawn - the base
        // overlay alone doesn't need to wait on any of this, but there's no
        // reason to render it separately first when the priority-joint pick
        // is already in hand by this point in the same run.
        await renderKeyFrameStills({
          store,
          skill: SKILL_ID,
          extractionId: extraction.id,
          videoPath: filePath,
          fps: result.fps,
          landmarks: frames,
          phases: result.phases,
          side: result.side,
          priorityJointFor: (phase) => feedback.perPhaseFeedback[phase]?.priorityJoint ?? null,
          workDir: STILLS_WORK_DIR,
        });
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
      priorFlaws,
      feedback: { ...feedback, drills },
    };
    const artifactPath = path.join(ARTIFACT_DIR, `${label}.json`);
    fs.writeFileSync(artifactPath, JSON.stringify(artifact, null, 2));
    console.log(`  artifact: ${path.relative(HERE, artifactPath)}`);

    summaries.push({ label, status: 'ok', evaluationId, coachSource: feedback.source });
  }

  await browser.close();

  console.log(`\n${'='.repeat(70)}\nSUMMARY\n${'='.repeat(70)}`);
  for (const s of summaries) {
    if (s.status !== 'ok') {
      console.log(`  ${String(s.label).padEnd(20)} INVALID (${s.failure})`);
      continue;
    }
    console.log(`  ${String(s.label).padEnd(20)} coach=${s.coachSource}  attempt_evaluations.id=${s.evaluationId ?? 'dry-run'}`);
  }
  console.log(`\nartifacts: ${path.relative(process.cwd(), ARTIFACT_DIR)}/`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
