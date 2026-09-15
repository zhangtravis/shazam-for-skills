// DEPRECATED for production as of docs/decisions/0015-on-device-ios-extraction.md
// - kept for Travis / comparison experiments, not the production path.
// scripts/ingestReferencesIOS.ts is the production replacement: same inbox/
// upload/band-rebuild logic, on-device iOS extraction instead of Python.
//
// Ingests generated reference clips: inbox folder -> Supabase -> tolerance band.
//
//   npm run ingest-references [skillId]
//
// Reads scripts/reference-inbox/<skill>/*.mp4, uploads each, extracts poses
// with the Python extractor, writes a pose_extractions row, archives the
// files, then RE-DERIVES the skill's band from every synthetic extraction in
// the database.
//
// See docs/GENERATING-REFERENCE-CLIPS.md for the human half (prompts, Flow
// settings, the accept/reject checklist) and ADR 0011 for why no validation
// stands between a clip here and the band all coaching is measured against.
//
// Deliberately NOT reading scripts/downloads/. That folder is read by both
// seedReferenceClips.ts and analyzeAttempt.ts, which is how one clip became
// a reference AND the attempt graded against it (issue #39). A clip's role
// should not be decided by which directory someone dropped it in.
import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeReferenceClip, describeMargin, type LateralityConfig, type MetricToleranceProfile } from 'pipeline';
import { loadSkill } from 'skill-registry';
import { rebuildReferenceBand } from 'reference-bands';
import { SupabaseStore, VIDEO_CLIPS_BUCKET, videoClipPath, type GenerationMetadata } from 'supabase-client';
import { extractClipLandmarks } from './pythonExtraction';
import { cacheReferenceStills } from './referenceStills';
import { diskLandmarksCache } from './landmarksCache';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.join(HERE, '..');
const SKILL_ID = process.argv[2] || 'basketball-free-throw';
const REEXTRACT = process.argv.includes('--reextract');
const MIN_CLIPS = 5;

const INBOX = path.join(HERE, 'reference-inbox', SKILL_ID);
const ARCHIVE = path.join(HERE, 'reference-archive', SKILL_ID);

/** Content hash, not a hash of the prompt. Flow is non-deterministic: the
 * same prompt run twice yields two genuinely different clips, and both are
 * legitimate independent samples. Hashing the request would silently collapse
 * them into one and halve the sample size. Hashing the artefact answers the
 * question we actually have - "is this the same video I already ingested?"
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

/** Exact `<basename>.txt` first, else the longest .txt whose basename is a
 * prefix of the clip's - one Flow generation can emit several videos from a
 * single prompt, and duplicating the file per output is busywork. */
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

/** The .txt is `key: value` lines plus a free-text prompt. Anything it does
 * not recognise is preserved verbatim under `raw`, so a field added to the
 * file today is still in the database when someone looks for it later. */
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

  // Task 7 (#11 R6/content/skills.json migration): loadSkill replaces the
  // old content/skills.json read and validates the file itself, so no
  // "no entry" check is needed. metricTolerances is derived from
  // skill.metrics (same derivation as scripts/ingestReferencesIOS.ts's
  // identical comment) since the new per-skill file inlines tolerance per
  // metric instead of a separate top-level block.
  const skill = loadSkill(SKILL_ID);
  const laterality: LateralityConfig = skill.laterality as LateralityConfig;
  const tolerances: MetricToleranceProfile = Object.fromEntries(
    skill.metrics.map((m) => [m.name, m.tolerance]),
  );

  const store = new SupabaseStore('service', { landmarksCache: diskLandmarksCache() });
  await store.ensureBucket(VIDEO_CLIPS_BUCKET);
  fs.mkdirSync(ARCHIVE, { recursive: true });

  console.log(`${clips.length} clip(s) in ${path.relative(REPO_ROOT, INBOX)}\n`);
  const failures: Array<{ clip: string; reason: string }> = [];
  let ingested = 0;
  let skipped = 0;

  for (const mp4Path of clips) {
    const name = path.basename(mp4Path);
    const label = labelFor(mp4Path);
    console.log(`  ${name} -> ${label}`);

    try {
      // Cheapest check first, so a re-run wastes no upload. The
      // video_clips(skill, label) unique index is the real guard - the
      // archive folder is only a fast path, and losing it must not let a
      // clip be double-counted into the band.
      const existing = await store.getVideoClipByLabel(SKILL_ID, label);
      if (existing && !REEXTRACT) {
        console.log(`    already ingested (video_clips.id=${existing.id}) - archiving`);
        archive(mp4Path, txtFiles);
        skipped++;
        continue;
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

      const { frames, width, height, fps } = await extractClipLandmarks(mp4Path, {
        onDiagnostic: (line) => console.log(`    ${line}`),
      });
      const analysis = analyzeReferenceClip(frames, laterality, skill);
      console.log(
        `    ${width}x${height} side=${analysis.side} yaw=${analysis.canonicalYawDegrees.toFixed(1)}deg ` +
          `phases=${JSON.stringify(analysis.phases)}`,
      );
      console.log(`    lateralityConfident=${analysis.lateralityConfident} (${describeMargin(analysis.lateralityMargin)})`);
      // Not filtered here - this row is still written either way (raw
      // history, same as every other ingested clip). rebuildReferenceBand
      // re-derives confidence itself from the stored landmarks and excludes
      // this extraction from the band if it isn't confident (see #9). This
      // log line exists so a human watching ingest output notices a
      // borderline clip immediately, not only if they later go looking.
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
      });
      console.log(`    pose_extractions.id=${extraction.id}`);

      // Same reason as ingestReferencesIOS.ts's identical call: stills are
      // cached next to the extraction row that keys them, before the clip is
      // archived out from under this. Deprecated path, but a clip ingested
      // through it must not land in the same "Not detected" state golf did.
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
      // One bad clip must not abort the batch - a run of 8 where clip 5 is
      // corrupt should yield 7 good clips, not zero. The file stays in the
      // inbox so a re-run retries only what failed.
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
        `!! Ranges are min/max over ${result.nClips} sample(s). At n=1 a band has zero width and\n` +
        `!! rejects every attempt; at small n one outlier defines an endpoint and silently\n` +
        `!! disables that metric's coaching.\n` +
        `!! This band is a smoke-test artifact, NOT a reference. Do not show it to anyone\n` +
        `!! outside the team (ADR 0011).`,
    );
  }
}

/** A prompt shared by several clips (prefix match) can't move with any one of
 * them, so it is swept once no clip in the inbox still needs it. Leaving it
 * would strand the only local copy of a prompt in a folder whose entire
 * meaning is "not yet processed". */
function sweepOrphanPrompts(txtFiles: string[]) {
  if (!fs.existsSync(INBOX)) return;
  if (fs.readdirSync(INBOX).some((f) => /\.(mp4|mov)$/i.test(f))) return;
  fs.mkdirSync(ARCHIVE, { recursive: true });
  for (const txt of txtFiles) {
    if (fs.existsSync(txt)) fs.renameSync(txt, path.join(ARCHIVE, path.basename(txt)));
  }
}

/** Moves the clip and any prompt files sharing its prefix out of the inbox.
 * Only ever called after the pose_extractions row is safely written. */
function archive(mp4Path: string, txtFiles: string[]) {
  const stem = path.basename(mp4Path, path.extname(mp4Path));
  fs.renameSync(mp4Path, path.join(ARCHIVE, path.basename(mp4Path)));
  for (const txt of txtFiles) {
    if (!fs.existsSync(txt)) continue;
    const txtStem = path.basename(txt, '.txt');
    // A shared prompt (prefix match) stays put while other clips still need
    // it; only an exact pair moves with its clip.
    if (txtStem === stem) fs.renameSync(txt, path.join(ARCHIVE, path.basename(txt)));
  }
}

main().catch((err) => {
  console.error(`\n${err.message}`);
  process.exit(1);
});
