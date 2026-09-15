// Production reference-clip ingestion (see
// docs/decisions/0015-on-device-ios-extraction.md) - the same inbox/upload/
// band-rebuild logic as scripts/ingestReferences.ts (deprecated, kept for
// Travis / comparison), with on-device iOS extraction
// (scripts/iosExtraction.ts, running mac-reference-harness/ in the iOS
// Simulator) instead of the Python extractor.
//
//   npm run ingest-references-ios [skillId]
//
// Reads scripts/reference-inbox/<skill>/*.mp4, uploads each, extracts poses
// via the official MediaPipe iOS SDK, writes a pose_extractions row, archives
// the files, then RE-DERIVES the skill's band from every synthetic
// extraction in the database.
//
// See docs/GENERATING-REFERENCE-CLIPS.md for the human half (prompts, Flow
// settings, the accept/reject checklist) and ADR 0011 for why no validation
// stands between a clip here and the band all coaching is measured against.
//
// Slower per clip than the deprecated Python path (a full Xcode build +
// Simulator cycle per clip, tens of seconds) - see iosExtraction.ts's own
// top comment for why that's an acceptable tradeoff for an occasional,
// human-supervised action.
//
// Deliberately NOT reading scripts/downloads/ - see ingestReferences.ts's
// identical comment (issue #39) for why a clip's role must not be decided
// by which directory someone dropped it in.
import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeReferenceClip, describeMargin, type LateralityConfig, type MetricToleranceProfile } from 'pipeline';
import { loadSkill } from 'skill-registry';
import { rebuildReferenceBand } from 'reference-bands';
import { SupabaseStore, VIDEO_CLIPS_BUCKET, videoClipPath, type GenerationMetadata } from 'supabase-client';
import { extractClipLandmarksIOS } from './iosExtraction';
import { cacheReferenceStills } from './referenceStills';
import { diskLandmarksCache } from './landmarksCache';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.join(HERE, '..');
const SKILL_ID = process.argv[2] || 'basketball-free-throw';
const REEXTRACT = process.argv.includes('--reextract');
const MIN_CLIPS = 5;

const INBOX = path.join(HERE, 'reference-inbox', SKILL_ID);
const ARCHIVE = path.join(HERE, 'reference-archive', SKILL_ID);

/** Content hash, not a hash of the prompt - see ingestReferences.ts's
 * identical function for why (Flow is non-deterministic; hashing the
 * artefact, not the request, is what actually answers "have I seen this
 * exact video before").
 *
 * No date component, on purpose: this label is the key `getVideoClipByLabel`
 * dedups on (backed by the `video_clips(skill, label)` unique index), so it
 * has to be a pure function of the file's bytes. An earlier version prefixed
 * today's date, which meant re-ingesting the identical mp4 on a later day
 * produced a different label, missed the dedup check, and silently
 * double-counted that clip in the band. */
function labelFor(mp4Path: string): string {
  const digest = crypto.createHash('sha256').update(fs.readFileSync(mp4Path)).digest('hex');
  return `${SKILL_ID.replace(/^[a-z]+-/, '')}-${digest.slice(0, 10)}`;
}

function findPrompt(mp4Path: string, txtFiles: string[]): string | null {
  const stem = path.basename(mp4Path, path.extname(mp4Path));
  const exact = txtFiles.find((t) => path.basename(t, '.txt') === stem);
  const chosen =
    exact ??
    txtFiles
      .filter((t) => stem.startsWith(path.basename(t, '.txt')))
      .sort((a, b) => path.basename(b).length - path.basename(a).length)[0];
  return chosen ? fs.readFileSync(chosen, 'utf8').trim() : null;
}

function parseGeneration(text: string | null): GenerationMetadata | null {
  if (!text) return null;
  const meta: GenerationMetadata = { raw: text };
  const cohort = /^cohort:\s*(.+)$/m.exec(text);
  if (cohort) meta.cohort = cohort[1].trim();
  const prompt = /^prompt:\s*([\s\S]+)$/m.exec(text);
  meta.prompt = (prompt ? prompt[1] : text).trim();
  meta.model = 'google-flow';
  meta.generatedAt = new Date().toISOString().slice(0, 10);
  return meta;
}

async function main() {
  if (!fs.existsSync(INBOX)) {
    throw new Error(`No inbox at ${INBOX} - create it and drop clips in. See docs/GENERATING-REFERENCE-CLIPS.md`);
  }
  const entries = fs.readdirSync(INBOX);
  const clips = entries.filter((f) => /\.(mp4|mov)$/i.test(f)).sort().map((f) => path.join(INBOX, f));
  const txtFiles = entries.filter((f) => f.endsWith('.txt')).map((f) => path.join(INBOX, f));

  if (clips.length === 0) {
    console.log(`No clips in ${INBOX}. Nothing to ingest.`);
    sweepOrphanPrompts(txtFiles);
    return;
  }

  // skill-registry validates the file (phases/signals/fns/strategies/tolerance
  // invariants) and throws a pointed error itself for an unknown id, so no
  // Array.isArray tolerance or "no entry" check is needed here any more -
  // content/skills/*.json is one file per skill, not a single-object-or-list
  // file the way content/skills.json (the old format) was.
  const skill = loadSkill(SKILL_ID);
  const laterality: LateralityConfig = skill.laterality as LateralityConfig;
  // MetricDecl.tolerance is structurally a MetricTolerance ({tolerance,
  // ceiling, min, max?}) - the old skills.json kept these in a separate
  // top-level `metricTolerances` map; the new format inlines one per metric,
  // so this rebuilds that same shape from skill.metrics.
  const tolerances: MetricToleranceProfile = Object.fromEntries(
    skill.metrics.map((m) => [m.name, m.tolerance]),
  );

  const store = new SupabaseStore('service', { landmarksCache: diskLandmarksCache() });
  await store.ensureBucket(VIDEO_CLIPS_BUCKET);
  fs.mkdirSync(ARCHIVE, { recursive: true });

  console.log(`${clips.length} clip(s) in ${path.relative(REPO_ROOT, INBOX)} - extracting on-device (iOS Simulator, this is slower than the old Python path per clip)\n`);
  const failures: Array<{ clip: string; reason: string }> = [];
  let ingested = 0;
  let skipped = 0;

  for (const mp4Path of clips) {
    const name = path.basename(mp4Path);
    const label = labelFor(mp4Path);
    console.log(`  ${name} -> ${label}`);

    try {
      // A video_clips row alone does NOT mean this clip is done: uploading
      // and extracting are two separate steps below, and a clip that
      // uploaded successfully but then failed extraction (a transient
      // Simulator/build failure, say) used to look identical here to one
      // that finished cleanly - getVideoClipByLabel found the row either
      // way, so a retry silently archived the source file having never
      // created its pose_extractions row at all. Requiring BOTH is what
      // makes "left in the inbox for a retry" (the failure path below)
      // actually retryable rather than a one-shot dedup trap.
      const existing = await store.getVideoClipByLabel(SKILL_ID, label);
      const existingExtraction = existing ? await store.getLatestPoseExtractionSummary(existing.id) : null;
      if (existing && existingExtraction && !REEXTRACT) {
        console.log(`    already ingested (video_clips.id=${existing.id}, pose_extractions.id=${existingExtraction.id}) - archiving`);
        archive(mp4Path, txtFiles);
        skipped++;
        continue;
      }
      if (existing && !existingExtraction) {
        console.log(`    video_clips.id=${existing.id} exists but has no pose_extractions row yet - resuming extraction`);
      }

      const promptText = findPrompt(mp4Path, txtFiles);
      if (!promptText) {
        console.warn(`    WARNING: no .txt prompt found. Prompt iteration is the only quality loop that exists (ADR 0011).`);
      }

      let clipId = existing?.id;
      if (!existing) {
        const storagePath = videoClipPath(SKILL_ID, 'reference', `${label}.mp4`);
        await store.uploadObject(VIDEO_CLIPS_BUCKET, storagePath, fs.readFileSync(mp4Path), 'video/mp4');
        const row = await store.createVideoClip({
          skill: SKILL_ID,
          role: 'reference',
          label,
          storagePath,
          source: 'synthetic',
          generation: parseGeneration(promptText),
        });
        clipId = row.id;
        console.log(`    uploaded + video_clips.id=${row.id} (source=synthetic)`);
      }

      const { frames, width, height, fps } = await extractClipLandmarksIOS(mp4Path, {
        onDiagnostic: (line) => console.log(`    ${line}`),
      });
      const analysis = analyzeReferenceClip(frames, laterality, skill);
      console.log(
        `    ${width}x${height} side=${analysis.side} yaw=${analysis.canonicalYawDegrees.toFixed(1)}deg ` +
          `phases=${JSON.stringify(analysis.phases)}`,
      );
      console.log(`    lateralityConfident=${analysis.lateralityConfident} (${describeMargin(analysis.lateralityMargin)})`);
      if (!analysis.lateralityConfident) {
        console.warn(`    NOTE: ambiguous laterality pick - will be excluded from the band when it's rebuilt below.`);
      }

      const extraction = await store.createPoseExtraction({
        clipId: clipId!,
        fps: analysis.fps,
        canonicalYawDegrees: analysis.canonicalYawDegrees,
        shootingSide: analysis.side,
        keyFrames: analysis.phases,
        features: analysis.metrics,
        landmarks: frames,
        extractionSource: 'ios_ondevice',
      });
      console.log(`    pose_extractions.id=${extraction.id} (extraction_source=ios_ondevice)`);

      // Before archiving: this needs the clip where it still is. Stills are
      // written next to the extraction row that keys them so the two cannot
      // diverge - an extraction with no stills renders as "Not detected" in
      // every COACH panel, which is how golf shipped. See referenceStills.ts.
      await cacheReferenceStills({
        store,
        skill: SKILL_ID,
        extractionId: extraction.id,
        videoPath: mp4Path,
        fps: analysis.fps,
        landmarks: frames,
        phases: analysis.phases,
        side: analysis.side,
      });

      archive(mp4Path, txtFiles);
      ingested++;
    } catch (err) {
      const reason = (err as Error).message;
      console.error(`    FAILED: ${reason.split('\n')[0]}`);
      failures.push({ clip: name, reason });
    }
    console.log();
  }

  sweepOrphanPrompts(txtFiles);

  console.log(`ingested ${ingested}, skipped ${skipped}, failed ${failures.length}\n`);
  if (failures.length) {
    console.error('Left in the inbox for a retry:');
    for (const f of failures) console.error(`  ${f.clip}: ${f.reason.split('\n')[0]}`);
    console.error();
  }

  const result = await rebuildReferenceBand(store, SKILL_ID, {
    source: 'synthetic', minClips: MIN_CLIPS, tolerances, laterality,
    referenceView: skill.referenceView,
  });
  console.log(`reference_bands.id=${result.bandId} rebuilt from ${result.nClips} synthetic clip(s)`);
  console.log(`  ${result.labels.join('\n  ')}`);

  if (result.excludedForAmbiguousLaterality.length > 0) {
    console.warn(
      `\n!! ${result.excludedForAmbiguousLaterality.length} synthetic clip(s) excluded from the band on ambiguous ` +
        `laterality (see #9): ${result.excludedForAmbiguousLaterality.join(', ')}.\n` +
        `!! Their pose_extractions rows are still written; they just don't count toward the band.`,
    );
  }

  if (result.mixedViewWarning) {
    console.warn(`\n!! ${result.mixedViewWarning}`);
  }

  if (result.belowFloor) {
    console.warn(
      `\n!! WARNING: band built from ${result.nClips} clip(s), below the floor of ${result.minClips}.\n` +
        `!! This band is a smoke-test artifact, NOT a reference. Do not show it to anyone\n` +
        `!! outside the team (ADR 0011).`,
    );
  }
}

function sweepOrphanPrompts(txtFiles: string[]) {
  if (!fs.existsSync(INBOX)) return;
  if (fs.readdirSync(INBOX).some((f) => /\.(mp4|mov)$/i.test(f))) return;
  fs.mkdirSync(ARCHIVE, { recursive: true });
  for (const txt of txtFiles) {
    if (fs.existsSync(txt)) fs.renameSync(txt, path.join(ARCHIVE, path.basename(txt)));
  }
}

function archive(mp4Path: string, txtFiles: string[]) {
  const stem = path.basename(mp4Path, path.extname(mp4Path));
  fs.renameSync(mp4Path, path.join(ARCHIVE, path.basename(mp4Path)));
  for (const txt of txtFiles) {
    if (!fs.existsSync(txt)) continue;
    const txtStem = path.basename(txt, '.txt');
    if (txtStem === stem) fs.renameSync(txt, path.join(ARCHIVE, path.basename(txt)));
  }
}

main().catch((err) => {
  console.error(`\n${err.message}`);
  process.exit(1);
});
