// Re-tracks a skill's reference clips on the GPU tracker, in two reviewed steps.
//
// Exit codes: 0 ok (apply: bands ready to rebuild), 1 refusal / write failure / failed clip,
// 2 apply wrote its rows but bands are NOT ready to rebuild.
//
//   1. Track (paid, writes NO database row):
//        npm run track-references --workspace scripts -- <skill> [--only <label,...>]
//      prints a spend preview and stops. Add --confirm-spend to track: each clip
//      is tracked ONCE by a direct call of the deployed tracker
//      (tracker/call_track.py). The tracker uploads its tracks to
//      tracks/<skill>/reference-runs/<runId>/<clipId>.tracks.json.gz, and the run's
//      review report goes beside them as report.json. It prints the run id and,
//      per clip, phases, side, laterality confidence and every change against
//      the clip's current row.
//
//   2. Apply (no GPU call), only after a person has reviewed every clip:
//        npm run track-references --workspace scripts -- <skill> --apply --run <runId> [--only <label,...>]
//      re-analyses each clip from exactly those stored tracks, refuses to write
//      anything if a result (phases, side, metrics) differs from the reviewed
//      report or the clips' tracker versions differ, then writes one
//      `gpu_server` reference row per clip pointing at the tracker's own upload.
//
// Then rebuild the band (apply prints the sequence, and says DO NOT while any
// reference clip of the skill lacks a gpu_server row from that tracker).
//
// Why two steps: a reference row moves the band every attempt is scored
// against, so a person reviews what gets written, and GPU is paid once.
import 'dotenv/config';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseClipTracks, type ClipTracks, type SkillDefinition } from 'pipeline';
import { loadSkill } from 'skill-registry';
import {
  SupabaseStore, TRACKS_BUCKET, VIDEO_CLIPS_BUCKET, referenceRunReportPath, referenceTracksPath,
  type PoseExtractionSummary, type SkillId, type VideoClipRow,
} from 'supabase-client';
import { diskLandmarksCache } from './landmarksCache';
import { analyzeTracks } from './referenceTracksAnalysis';
import { InterruptGuard, createDirectTrackerRunner, readModalBillingUsd, type TrackerRunner } from './trackReferencesProcess';
import {
  A10_USD_PER_SECOND, RUN_REPORT_FORMAT, compareWithPrevious, estimateSpend, formatClipEntry, formatSpendPreview, parseRunReport,
  resultDifferences, resultOf, type ClipEntry, type FailedClip, type RunReport, type StoredSummary, type TrackedClip,
} from './trackReferencesReport';

/** The tracker downloads the video at the start of its job; an hour covers a cold start. */
const VIDEO_URL_TTL_SECONDS = 3600;
const COMMAND = 'npm run track-references --workspace scripts --';
/** Process exit codes. Apply is the only step that can exit 2. */
export const EXIT_OK = 0;
/** A refusal, a write failure, a failed clip, or nothing to track. */
export const EXIT_FAILURE = 1;
/** Apply wrote everything it was asked to, but the skill is not ready for a band rebuild. */
export const EXIT_BANDS_NOT_READY = 2;
const USAGE = 'Usage: track-references <skill> [--only <label,...>] [--confirm-spend]\n'
  + '       track-references <skill> --apply --run <runId> [--only <label,...>]\n'
  + `Exit codes: ${EXIT_OK} ok (apply: bands ready to rebuild); ${EXIT_FAILURE} refused, write failure or failed clip;`
  + ` ${EXIT_BANDS_NOT_READY} apply wrote its rows but bands are NOT ready to rebuild.`;

type Store = Pick<SupabaseStore, 'getVideoClips' | 'getLatestPoseExtractionSummariesForClips' | 'getExtractionLastTimestampsMs'
  | 'createSignedUrl' | 'createSignedUploadUrl' | 'downloadTracks' | 'downloadObject' | 'uploadObject' | 'createPoseExtraction'>;
type Log = (line?: string) => void;

const labelOf = (clip: Pick<VideoClipRow, 'id' | 'label'>) => clip.label ?? clip.id;
/** Every message that reaches the report or the terminal: a signed URL is a credential. */
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error)).replace(/https?:\/\/\S+/g, '[URL redacted]');
const failed = (clip: Pick<VideoClipRow, 'id' | 'label'>, error: string): FailedClip => ({ clipId: clip.id, label: labelOf(clip), status: 'failed', error });
const isTracked = (clip: ClipEntry): clip is TrackedClip => clip.status === 'ok';

/** Sortable (Task 13's sweep ages runs by it) and a valid path segment. */
export function newRunId(now: Date): string {
  return `${now.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')}-${randomBytes(4).toString('hex')}`;
}

export interface CliArgs { skillId: string; only: string[] | undefined; confirmSpend: boolean; runId: string | undefined }

export function parseArgs(argv: string[]): CliArgs {
  const positional: string[] = [];
  let apply = false;
  let confirmSpend = false;
  let runId: string | undefined;
  let only: string[] | undefined;
  // A flag's value never starts with "--": `--run --only a` must not swallow `--only`.
  const valueAt = (index: number) => (argv[index]?.startsWith('--') ? undefined : argv[index]);
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]!;
    if (arg === '--apply') apply = true;
    else if (arg === '--confirm-spend') confirmSpend = true;
    else if (arg === '--run') {
      runId = valueAt(++index);
      if (!runId) throw new Error(`--run needs a run id\n${USAGE}`);
    } else if (arg === '--only') {
      only = [...new Set((valueAt(++index) ?? '').split(',').map((label) => label.trim()).filter(Boolean))];
      if (only.length === 0) throw new Error(`--only needs a comma-separated list of clip labels\n${USAGE}`);
    } else if (arg.startsWith('--')) throw new Error(`unknown option ${arg}\n${USAGE}`);
    else positional.push(arg);
  }
  if (positional.length !== 1) throw new Error(USAGE);
  if (apply && !runId) throw new Error(`--apply needs --run <runId> from a tracking run\n${USAGE}`);
  if (!apply && runId !== undefined) throw new Error(`--run is only for --apply\n${USAGE}`);
  if (apply && confirmSpend) throw new Error(`--confirm-spend is for the tracking run; --apply makes no GPU call\n${USAGE}`);
  return { skillId: positional[0]!, only, confirmSpend, runId };
}

/** The skill's reference clips, or just the ones `--only` names - every one of
 * which must exist, so a typo fails here instead of silently tracking nothing. */
export async function referenceClips(store: Pick<Store, 'getVideoClips'>, skillId: SkillId, only?: string[]): Promise<VideoClipRow[]> {
  const clips = await store.getVideoClips(skillId, 'reference');
  if (!only) return clips;
  const unknown = only.filter((label) => !clips.some((clip) => labelOf(clip) === label));
  if (unknown.length > 0) throw new Error(`--only names no reference clip of ${skillId}: ${unknown.join(', ')}`);
  return clips.filter((clip) => only.includes(labelOf(clip)));
}

const storedSummary = (row: PoseExtractionSummary): StoredSummary => ({
  extractionId: row.id, extractionSource: row.extraction_source, trackerVersion: row.tracker_version,
  phases: row.key_frames as unknown as Record<string, number> | null, side: row.shooting_side, metrics: row.features,
});

// ---------------------------------------------------------------- step 1: track

async function spendPreview(store: Store, skillId: SkillId, clips: VideoClipRow[], billing: MainDeps['billing']): Promise<string[]> {
  // Summary rows and a server-side slice of each one's last frame: no landmarks downloaded.
  const current = await store.getLatestPoseExtractionSummariesForClips(clips.map((clip) => clip.id));
  let lengthsMs = new Map<string, number>();
  let lengthError: string | undefined;
  try {
    lengthsMs = await store.getExtractionLastTimestampsMs([...current.values()].map((row) => row.id));
  } catch (error) {
    lengthError = messageOf(error);
  }
  const seconds = clips.map((clip) => {
    const ms = lengthsMs.get(current.get(clip.id)?.id ?? '');
    return ms === undefined ? undefined : ms / 1000;
  });
  return formatSpendPreview(skillId, estimateSpend(seconds), await billing(), lengthError);
}

export interface TrackDeps {
  store: Store;
  runner: TrackerRunner;
  runId: string;
  guard?: Pick<InterruptGuard, 'interrupted'>;
  now?: () => Date;
  log?: Log;
}

async function trackClip(skill: SkillDefinition, clip: VideoClipRow, current: PoseExtractionSummary | null, deps: TrackDeps): Promise<ClipEntry> {
  const tracksPath = referenceTracksPath(skill.id as SkillId, clip.id, deps.runId);
  let gpuSeconds: number | undefined;
  try {
    const videoUrl = await deps.store.createSignedUrl(VIDEO_CLIPS_BUCKET, clip.storage_path, VIDEO_URL_TTL_SECONDS);
    // No upsert: the tracker's own upload is the only write this path ever gets,
    // and it is the object a row will reference - never a re-serialised copy.
    const tracksUploadUrl = await deps.store.createSignedUploadUrl(TRACKS_BUCKET, tracksPath);
    const call = await deps.runner({ clipId: clip.id, videoUrl, tracksUploadUrl, objects: skill.tracking?.objects ?? [], callbackUrl: null });
    gpuSeconds = call.report.gpuSeconds;
    // call_track.py returns only after the tracker's upload succeeded: nothing to poll for.
    const tracks = parseClipTracks(await deps.store.downloadTracks(tracksPath));
    if (tracks.trackerVersion !== call.report.trackerVersion) {
      throw new Error(`the stored tracks say tracker ${tracks.trackerVersion} but the call reported ${call.report.trackerVersion}`);
    }
    const result = resultOf(analyzeTracks(tracks, skill));
    const previous = current ? storedSummary(current) : null;
    return {
      clipId: clip.id, label: labelOf(clip), status: 'ok', tracksPath, trackerVersion: tracks.trackerVersion, gpuSeconds,
      wallSeconds: call.wallSeconds, clipSeconds: tracks.video.durationMs / 1000, result, previous, changes: compareWithPrevious(result, previous),
    };
  } catch (error) {
    return { ...failed(clip, messageOf(error)), ...(gpuSeconds === undefined ? {} : { gpuSeconds }) };
  }
}

async function saveReport(store: Store, reportPath: string, report: RunReport): Promise<void> {
  try {
    await store.uploadObject(TRACKS_BUCKET, reportPath, Buffer.from(JSON.stringify(report, null, 2)), 'application/json');
  } catch (error) {
    // Stop rather than keep paying for clips that could never be applied.
    throw new Error(`Stopping: the run report could not be saved to tracks/${reportPath} (${messageOf(error)}). `
      + `${report.clips.filter(isTracked).length} clip(s) were tracked; without the report they cannot be applied.`);
  }
}

/** Step 1. Tracks each clip once and saves the review report; writes no row. */
export async function trackRun(skill: SkillDefinition, clips: VideoClipRow[], deps: TrackDeps): Promise<RunReport> {
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? console.log;
  const reportPath = referenceRunReportPath(skill.id as SkillId, deps.runId);
  const report: RunReport = {
    format: RUN_REPORT_FORMAT, skill: skill.id, runId: deps.runId, createdAt: now().toISOString(), finishedAt: null, interrupted: false, clips: [],
  };
  const current = await deps.store.getLatestPoseExtractionSummariesForClips(clips.map((clip) => clip.id));
  for (const [index, clip] of clips.entries()) {
    if (deps.guard?.interrupted) {
      report.interrupted = true;
      report.clips.push(failed(clip, 'not run: the run was interrupted'));
      continue;
    }
    log(`[${index + 1}/${clips.length}] tracking ${labelOf(clip)} ...`);
    const entry = await trackClip(skill, clip, current.get(clip.id) ?? null, deps);
    report.clips.push(entry);
    for (const line of formatClipEntry(entry)) log(line);
    // After every clip, not once at the end: if this process dies, every clip
    // already paid for stays reviewable and appliable.
    await saveReport(deps.store, reportPath, report);
  }
  report.interrupted ||= deps.guard?.interrupted ?? false;
  report.finishedAt = now().toISOString();
  await saveReport(deps.store, reportPath, report);
  return report;
}

/** What to do next after step 1. "rebuild" appears only when every clip succeeded
 * and the run covered every reference clip of the skill (`wholeSkill`). */
export function runSummaryLines(report: RunReport, wholeSkill = true): string[] {
  const tracked = report.clips.filter(isTracked);
  const failedLabels = report.clips.filter((clip) => !isTracked(clip)).map((clip) => clip.label);
  const gpuSeconds = report.clips.reduce((sum, clip) => sum + (clip.gpuSeconds ?? 0), 0);
  const lines = [
    '',
    `Run ${report.runId} (${report.skill}): ${tracked.length} of ${report.clips.length} clip(s) tracked; ${gpuSeconds.toFixed(1)} GPU s`
      + ` = $${(gpuSeconds * A10_USD_PER_SECOND).toFixed(2)} at the A10 rate (Modal also bills container start-up).`,
    `Review report saved in Storage beside the run's tracks: tracks/${referenceRunReportPath(report.skill as SkillId, report.runId)}`,
    'Nothing was written to the database.',
  ];
  if (report.interrupted) lines.push('The run was INTERRUPTED: clips marked "not run" were never tracked.');
  if (failedLabels.length > 0) {
    lines.push(
      '',
      `!!! DO NOT rebuild bands for ${report.skill} !!! ${failedLabels.length} clip(s) failed: ${failedLabels.join(', ')}`,
      `Re-track just those, as a new run: ${COMMAND} ${report.skill} --only ${failedLabels.join(',')} --confirm-spend`,
    );
    if (tracked.length > 0) lines.push(`The ${tracked.length} clip(s) that succeeded can still be written after review: ${COMMAND} ${report.skill} --apply --run ${report.runId}`);
    return lines;
  }
  lines.push(
    '',
    'Every clip succeeded. Review every clip above, then write them (no GPU call):',
    `  ${COMMAND} ${report.skill} --apply --run ${report.runId}`,
  );
  // A subset can never be ready on its own, so only a whole-skill run points at the rebuild.
  lines.push(wholeSkill
    ? `then rebuild bands: npm run rebuild-band --workspace scripts -- ${report.skill} (apply prints the full sequence).`
    : 'This run covered only some clips: apply decides whether bands are ready to rebuild, so do not rebuild before its readiness check says so.');
  return lines;
}

// ---------------------------------------------------------------- step 2: apply

export interface ApplyDeps { store: Store; log?: Log }
interface Verified { entry: TrackedClip; tracks: ClipTracks; analysis: ReturnType<typeof analyzeTracks> }

async function loadRunReport(store: Store, skillId: SkillId, runId: string): Promise<RunReport> {
  const reportPath = referenceRunReportPath(skillId, runId);
  let bytes: ArrayBuffer;
  try {
    bytes = await store.downloadObject(TRACKS_BUCKET, reportPath);
  } catch (error) {
    throw new Error(`No report for run ${runId} of ${skillId} at tracks/${reportPath} (${messageOf(error)}). Use the run id a tracking run printed.`);
  }
  return parseRunReport(JSON.parse(new TextDecoder().decode(bytes)), { skill: skillId, runId });
}

function selectEntries(report: RunReport, only?: string[]): TrackedClip[] {
  if (only) {
    const unknown = only.filter((label) => !report.clips.some((clip) => clip.label === label));
    if (unknown.length > 0) throw new Error(`--only names no clip of run ${report.runId}: ${unknown.join(', ')}`);
    const failedNamed = report.clips.filter((clip) => only.includes(clip.label) && !isTracked(clip)).map((clip) => clip.label);
    if (failedNamed.length > 0) {
      throw new Error(`${failedNamed.join(', ')} failed in run ${report.runId}, so it has nothing to write for them. Re-track them with --only.`);
    }
  }
  return report.clips.filter(isTracked).filter((clip) => !only || only.includes(clip.label));
}

/** Every check that must pass before ANY row is written. */
async function verifyEntries(skill: SkillDefinition, runId: string, entries: TrackedClip[], store: Store) {
  const skillId = skill.id as SkillId;
  const refusals: string[] = [];
  const versions = new Set(entries.map((entry) => entry.trackerVersion));
  if (versions.size > 1) {
    refusals.push(`tracker versions differ across the clips (${entries.map((entry) => `${entry.label}: ${entry.trackerVersion}`).join(', ')}).`
      + ' A band must come from one tracker: apply one version with --only, or re-track.');
    return { toWrite: [], alreadyWritten: [], refusals };
  }
  const referenceIds = new Set((await store.getVideoClips(skillId, 'reference')).map((clip) => clip.id));
  const current = await store.getLatestPoseExtractionSummariesForClips(entries.map((entry) => entry.clipId));
  const toWrite: Verified[] = [];
  const alreadyWritten: TrackedClip[] = [];
  for (const entry of entries) {
    if (!referenceIds.has(entry.clipId)) { refusals.push(`${entry.label}: no longer a reference clip of ${skillId}`); continue; }
    if (entry.tracksPath !== referenceTracksPath(skillId, entry.clipId, runId)) { refusals.push(`${entry.label}: the report names tracks outside run ${runId}`); continue; }
    if (current.get(entry.clipId)?.tracks_path === entry.tracksPath) { alreadyWritten.push(entry); continue; }
    try {
      const tracks = parseClipTracks(await store.downloadTracks(entry.tracksPath));
      if (tracks.trackerVersion !== entry.trackerVersion) throw new Error(`stored tracks are tracker ${tracks.trackerVersion}, the report says ${entry.trackerVersion}`);
      const analysis = analyzeTracks(tracks, skill);
      const differences = resultDifferences(entry.result, resultOf(analysis));
      if (differences.length > 0) { refusals.push(`${entry.label}: re-analysis differs from the reviewed report: ${differences.join(', ')}`); continue; }
      toWrite.push({ entry, tracks, analysis });
    } catch (error) {
      refusals.push(`${entry.label}: ${messageOf(error)}`);
    }
  }
  return { toWrite, alreadyWritten, refusals };
}

/** Write failures by label. A failed insert NEVER deletes the tracks object:
 * a leftover object in this run's unique folder is harmless (sweeping stale
 * runs is separate work), while an insert that landed despite its error would
 * leave a row pointing at nothing. */
async function writeRows(verified: Verified[], store: Store, log: Log): Promise<Map<string, string>> {
  const failures = new Map<string, string>();
  for (const { entry, tracks, analysis } of verified) {
    try {
      await store.createPoseExtraction({
        clipId: entry.clipId, fps: analysis.fps, canonicalYawDegrees: analysis.canonicalYawDegrees, shootingSide: analysis.side,
        keyFrames: analysis.phases, features: analysis.metrics, landmarks: tracks.body, extractionSource: 'gpu_server',
        tracksPath: entry.tracksPath, trackerVersion: tracks.trackerVersion, gpuSeconds: entry.gpuSeconds, phaseSeekMs: analysis.phaseSeekMs,
      });
      log(`${entry.label}: written (gpu_server row, tracker ${tracks.trackerVersion}, tracks/${entry.tracksPath})`);
    } catch (error) {
      failures.set(entry.label, messageOf(error));
      log(`${entry.label}: WRITE FAILED - ${messageOf(error)}. Its tracks stay at tracks/${entry.tracksPath}; re-run this apply to retry.`);
    }
  }
  return failures;
}

/** "Rebuild bands" only when EVERY reference clip of the skill now has a
 * gpu_server row from this tracker version; otherwise DO NOT, naming each
 * clip that is missing and why. */
async function bandReadiness(store: Store, skillId: SkillId, report: RunReport, trackerVersion: string | undefined, writeFailures: Map<string, string>): Promise<{ ready: boolean; lines: string[] }> {
  const clips = await store.getVideoClips(skillId, 'reference');
  const current = await store.getLatestPoseExtractionSummariesForClips(clips.map((clip) => clip.id));
  const missing = clips.flatMap((clip) => {
    const row = current.get(clip.id);
    // A write failure comes first: an older gpu_server row of the same tracker version must not
    // stand in for the row this run just failed to write.
    if (!writeFailures.has(labelOf(clip)) && trackerVersion !== undefined && row?.extraction_source === 'gpu_server' && row.tracker_version === trackerVersion) return [];
    const inRun = report.clips.find((entry) => entry.clipId === clip.id);
    const why = writeFailures.has(labelOf(clip)) ? `write failed: ${writeFailures.get(labelOf(clip))}`
      : inRun && !isTracked(inRun) ? `failed in run ${report.runId}: ${inRun.error}`
      : row?.extraction_source === 'gpu_server' ? `tracker ${row.tracker_version}, not ${trackerVersion}`
      : 'not re-tracked yet';
    return [`  ${labelOf(clip)} (${why})`];
  });
  if (missing.length > 0) {
    return { ready: false, lines: ['', `!!! DO NOT rebuild bands for ${skillId} !!! ${missing.length} reference clip(s) have no gpu_server row from tracker ${trackerVersion ?? '(none)'}:`,
      ...missing, 'A band must come from one instrument: re-track those (--only), apply them, then rebuild.'] };
  }
  return { ready: true, lines: ['', `Every reference clip of ${skillId} now has a gpu_server row from tracker ${trackerVersion}. Rebuild bands and verify:`,
    `  npm run rebuild-band --workspace scripts -- ${skillId}`,
    `  npm run download-references --workspace scripts -- ${skillId} && npm run render-frames --workspace scripts -- ${skillId}`,
    '  npm run verify-reference-stills --workspace scripts',
    '  npm run verify-reference-phases --workspace scripts -- --fail-on-drift'] };
}

/** Step 2. Writes the reviewed clips of one run; no GPU call. Returns the exit code:
 * EXIT_OK when every selected clip is written (or already was) and the skill is ready
 * for a band rebuild; EXIT_FAILURE when anything was refused or failed to write;
 * EXIT_BANDS_NOT_READY when the rows are written but bands must not be rebuilt yet. */
export async function applyRun(skill: SkillDefinition, runId: string, only: string[] | undefined, deps: ApplyDeps): Promise<number> {
  const log = deps.log ?? console.log;
  const skillId = skill.id as SkillId;
  const report = await loadRunReport(deps.store, skillId, runId);
  if (!report.finishedAt) log(`Note: run ${runId} never finished (interrupted or died); only the clips it reports can be written.`);
  const selected = selectEntries(report, only);
  const { toWrite, alreadyWritten, refusals } = await verifyEntries(skill, runId, selected, deps.store);
  if (refusals.length > 0) {
    log(`REFUSED - the stored tracks no longer give what was reviewed in run ${runId}:`);
    for (const refusal of refusals) log(`  ${refusal}`);
    log('Nothing was written.');
    return EXIT_FAILURE;
  }
  for (const entry of alreadyWritten) log(`${entry.label}: already written from this run - skipped`);
  if (toWrite.length > 0) log(`Run ${runId}: ${toWrite.length} clip(s) re-analysed from the stored tracks, identical to the review; writing:`);
  for (const { entry } of toWrite) for (const line of formatClipEntry(entry)) log(line);
  const writeFailures = await writeRows(toWrite, deps.store, log);
  const trackerVersion = selected[0]?.trackerVersion ?? report.clips.find(isTracked)?.trackerVersion;
  const readiness = await bandReadiness(deps.store, skillId, report, trackerVersion, writeFailures);
  for (const line of readiness.lines) log(line);
  // A write failure is also "not ready", but it is the more serious signal: retry the apply.
  if (writeFailures.size > 0) return EXIT_FAILURE;
  return readiness.ready ? EXIT_OK : EXIT_BANDS_NOT_READY;
}

// ---------------------------------------------------------------- command line

export interface MainDeps {
  store: Store;
  runner: TrackerRunner;
  billing: () => Promise<{ meteredUsd: number } | { error: string }>;
  log: Log;
  now: () => Date;
  runId: string;
  guard: InterruptGuard;
}

/** Exit code: see EXIT_* above. Non-zero when any clip failed, anything was refused, or nothing could be tracked. */
export async function main(argv = process.argv.slice(2), env: Record<string, string | undefined> = process.env, deps: Partial<MainDeps> = {}): Promise<number> {
  const args = parseArgs(argv);
  const log = deps.log ?? console.log;
  const missing = ['SUPABASE_URL', 'SUPABASE_SECRET_KEY'].filter((key) => !env[key]);
  if (missing.length > 0) throw new Error(`Missing configuration: ${missing.join(', ')} (scripts/.env)`);
  const skill = loadSkill(args.skillId);
  const skillId = skill.id as SkillId;
  // The disk cache means the new rows' landmarks are cached as they are written,
  // so verify-reference-phases and reanalyze-references never download them.
  const store = deps.store ?? new SupabaseStore('service', { url: env.SUPABASE_URL, serviceKey: env.SUPABASE_SECRET_KEY, landmarksCache: diskLandmarksCache() });
  if (args.runId !== undefined) return applyRun(skill, args.runId, args.only, { store, log });

  const clips = await referenceClips(store, skillId, args.only);
  if (clips.length === 0) {
    log(`${skillId} has no reference clips: nothing to track.`);
    return EXIT_FAILURE;
  }
  for (const line of await spendPreview(store, skillId, clips, deps.billing ?? (() => readModalBillingUsd()))) log(line);
  if (!args.confirmSpend) {
    log('');
    log('PREVIEW ONLY: no GPU call was made. To track these clips, re-run with --confirm-spend.');
    return EXIT_OK;
  }

  const guard = deps.guard ?? new InterruptGuard().install();
  try {
    const now = deps.now ?? (() => new Date());
    const runId = deps.runId ?? newRunId(now());
    log('');
    log(`Run ${runId}: tracking ${clips.length} clip(s), one direct tracker call each. Ctrl-C cancels the running call and stops.`);
    const report = await trackRun(skill, clips, { store, runner: deps.runner ?? createDirectTrackerRunner({ guard }), runId, guard, now, log });
    for (const line of runSummaryLines(report, args.only === undefined)) log(line);
    return report.clips.every(isTracked) ? EXIT_OK : EXIT_FAILURE;
  } finally {
    if (!deps.guard) guard.dispose();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((code) => { process.exitCode = code; }).catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
