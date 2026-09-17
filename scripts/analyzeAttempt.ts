// DEPRECATED extraction path for production as of
// docs/decisions/0015-on-device-ios-extraction.md - this script still uses
// the Python extractor (extractor/, via pythonExtraction.ts), kept for
// Travis / comparison experiments since it remains a useful local
// regression driver. Production attempts now extract on-device; see
// app/modules/pose-extractor/.
//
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
//   npx tsx analyzeAttempt.ts --force ...          # run a label even if it has a
//                                                     role='reference' row (see #39 below)
//
// Refuses, by default, to run a label that already has a role='reference' row for this
// skill - registering it as an attempt would grade it against a band it may itself
// contribute to (issue #39: exactly this happened with free-throw-woman-left2). Since the
// no-args default is "every reference clip, as an attempt", that means the no-args
// invocation now does nothing without --force. Pass explicit labels for real attempt
// clips instead, or --force when deliberately re-checking a reference clip's own coaching
// output (e.g. for the "clip not in the band" cross-check #39 also asks for).

// Requires SUPABASE_URL/SUPABASE_SECRET_KEY in scripts/.env and the Python
// extractor installed (`cd extractor && uv venv --python 3.12 && uv pip
// install -e ".[dev]"`). No static server any more - the extractor reads the
// file off disk. ANTHROPIC_API_KEY is optional; without it every attempt
// uses the deterministic fallback.
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeAttempt as runAnalyzeAttempt, type LateralityConfig, type Phase } from 'pipeline';
import { loadSkill, toCoachSkillConfig } from 'skill-registry';
import { generateFeedback, type DrillSpec, type SkillConfig } from 'coach';
import { SupabaseStore, VIDEO_CLIPS_BUCKET, videoClipPath, type AttemptEvaluationRow } from 'supabase-client';
import { probeVideo } from './probeVideo';
import { renderKeyFrameStills } from './renderKeyFrameStills';
import { extractClipLandmarks } from './pythonExtraction';

const STILLS_WORK_DIR = path.join('output', 'rendered_frames');

const SKILL_ID = 'basketball-free-throw';
const DRY_RUN = process.argv.includes('--dry-run');
const FORCE = process.argv.includes('--force');
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ARTIFACT_DIR = path.join(HERE, 'output', 'attempts');

const labels = process.argv.slice(2).filter((a) => !a.startsWith('--'));

// Task 7 (#11 R6/content/skills.json migration): loadSkill replaces the old
// content/skills.json read.
// skill-registry's toCoachSkillConfig now owns this shape - shared by this
// file, workers/src/coachWorker.ts, and devtools/review/server.ts.
const skillEntry = loadSkill(SKILL_ID);
const skillConfig: SkillConfig = toCoachSkillConfig(skillEntry);

function fmt(n: unknown, d = 1): string {
  return typeof n === 'number' ? n.toFixed(d) : String(n);
}

/** Resolves the coach's drillNames back to full catalog objects. */
function resolveDrills(drillNames: string[]) {
  return drillNames
    .map((name) => (skillEntry.drillCatalog as DrillSpec[]).find((d) => d.name === name))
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
  // `headline` replaced `feedback` on 2026-09-10. `?? p.feedback` is what keeps
  // a previous session written before that from silently contributing nothing:
  // this object is cast through `as`, so a missing field is undefined rather
  // than an error, and progressNote would be grounded in nothing at all.
  const phases = previous.coach_output.perPhaseFeedback as Partial<
    Record<Phase, { headline?: string; feedback?: string; priorityJoint: string | null }>
  >;
  const flaws = Object.values(phases)
    .filter((p) => p && p.priorityJoint !== null)
    .map((p) => p!.headline ?? p!.feedback)
    .filter((text): text is string => typeof text === 'string' && text.length > 0);
  return flaws.length ? flaws : null;
}

async function main() {
  const store = new SupabaseStore('service');

  const band = await store.getReferenceBand(SKILL_ID);
  if (!band) throw new Error(`no reference_bands row for skill "${SKILL_ID}" - run "npm run extract-references" first`);
  console.log(`reference band loaded: ${band.source_extraction_ids.length} contributing clip(s)`);

  const clipRows = await store.getVideoClips(SKILL_ID, 'reference');
  const referenceLabels = new Set(clipRows.map((c) => c.label).filter((l): l is string => !!l));
  const targets = labels.length ? labels : clipRows.map((c) => c.label!).sort();
  console.log(`\nclips to analyze: ${targets.join(', ')}${DRY_RUN ? '  (DRY RUN - no DB/storage writes)' : ''}${FORCE ? '  (--force: self-grading refusal disabled)' : ''}`);
  console.log(process.env.ANTHROPIC_API_KEY ? 'coach: ANTHROPIC_API_KEY set - real Claude calls' : 'coach: no ANTHROPIC_API_KEY - deterministic fallback only');

  fs.mkdirSync(ARTIFACT_DIR, { recursive: true });

  const summaries: Array<Record<string, unknown>> = [];

  for (const label of targets) {
    console.log(`\n${'='.repeat(70)}\n${label}\n${'='.repeat(70)}`);

    // #39: a clip registered as role='reference' for this skill may have contributed to
    // the band it would now be diffed against - refuse rather than silently self-grade.
    if (referenceLabels.has(label) && !FORCE) {
      console.warn(`  REFUSING: "${label}" has a role='reference' row for ${SKILL_ID} - running it as an attempt risks grading it against a band it helped define (issue #39). Pass --force to override.`);
      summaries.push({ label, status: 'invalid', failure: 'self_grading_refused' });
      continue;
    }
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

    // ffprobe stays the frame-rate authority and is handed to the
    // extractor - see pythonExtraction.ts's `fps` option.
    const probe = await probeVideo(filePath);
    const t0 = Date.now();
    const { frames } = await extractClipLandmarks(filePath, { fps: probe.fps });
    const detected = frames.filter((f) => f.detected).length;
    console.log(`  landmarks: ${detected}/${frames.length} detected (${((Date.now() - t0) / 1000).toFixed(1)}s)`);

    const result = runAnalyzeAttempt(frames, band.metrics, skillEntry.laterality as LateralityConfig);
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
      // NOT covered by tsc or any test suite: `pf?.feedback` type-checks
      // clean because `feedback` is still an optional legacy field on
      // PhaseFeedback, so this line went blind to the 2026-09-10
      // per-phase-coaching payload (severity/headline/observation/
      // whyItMatters/correction) - the main local end-to-end debugging path
      // - with no error anywhere. Update this by hand whenever coach's
      // PhaseFeedback shape changes.
      const headline = pf?.headline ?? pf?.feedback;
      console.log(`    ${phase.padEnd(14)} joint=${String(pf?.priorityJoint).padEnd(9)} severity=${String(pf?.severity).padEnd(6)} ${headline}`);
      if (pf?.observation) console.log(`      observation:   ${pf.observation}`);
      if (pf?.whyItMatters) console.log(`      whyItMatters:  ${pf.whyItMatters}`);
      if (pf?.correction) console.log(`      correction:    ${pf.correction}`);
      if (pf?.keepDoing) console.log(`      keepDoing:     ${pf.keepDoing}`);
      if (pf?.workOnNext) console.log(`      workOnNext:    ${pf.workOnNext}`);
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
          source: { kind: 'fromVideo', videoPath: filePath },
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
